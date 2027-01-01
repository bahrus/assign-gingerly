/**
 * Resolve RHS path strings against a source object, then assign the
 * resolved values into a target using assignGingerly.
 * 
 * Combines resolveValues + assignGingerly into a single call.
 * Inherits all assignGingerly options (withMethods, aka, signal, etc.).
 * 
 * @param target - Object to merge resolved values into
 * @param pattern - Object whose RHS values may contain `?.` path strings
 * @param options - Options including `from` (source object) and any assignGingerly options
 * @returns The target object after merging
 * 
 * @example
 * const source = { theme: { color: 'red' }, label: 'Hello' };
 * const target = { color: 'blue', text: '' };
 * assignFrom(target, {
 *   color: '?.theme?.color',
 *   text: '?.label'
 * }, { from: source });
 * // target is now { color: 'red', text: 'Hello' }
 */
import { resolveValues } from './resolve/resolveValues.js';
import { withSnippetProtocol } from './handlers/snippets.js';
import {IAssignGingerlyOptions} from './types/assign-gingerly/types.js';
import assignGingerly from './assignGingerly.js';
import type { PermissionProcessor, PipeEntries, AssignFromHandler, AssignFromHandlerConstructor } from './types/assign-gingerly/types.js';
import { isEventRoot } from './utils/isEventRoot.js';
import {
  assignFrom, expandSubstitutions, categorizeKeys, handleSpreads, isHandlerCommand, loadHandlerCommands, parseMultiInvokeCommand
} from './assignFrom.js';

export interface AssignFromOptions extends IAssignGingerlyOptions {
  from: any;
  /** Enclosing `from`s for `$root` / `$parent` references, outermost first */
  fromStack?: any[];
  /** Named unary functions usable as RHS path segments, or descriptors of them (see PipeEntries) */
  pipes?: PipeEntries;
  protocols?: Record<string, (key: string) => any | Promise<any>>;
  where_x_in?: string[];
  where_y_in?: string[];
  where_z_in?: string[];
  pin?: Record<string, string | { qry: string } | { path: number[]; expect?: string; fallback?: boolean }>;
  at?: Record<string, number[] | { path: number[]; expect?: string; fallback?: boolean }>;
  handlers?: Record<string, AssignFromHandlerConstructor | string>;
  infer?: {
    byItemprop?: string[] | true;
    '|'?: string[] | true;
    byName?: string[] | true | { props: string[] | true; outside: string };
    '@'?: string[] | true | { props: string[] | true; outside: string };
    beVigilant?: boolean;
  };
  enhance?: Array<{ emc: string; matching?: string; parse?: boolean }>;
}

export type { AssignFromHandler, AssignFromHandlerConstructor };

/** Pipes objects already looked at: the load in progress, if one of their entries needed dataPipes. */
const dataPipesLoads = new WeakMap<PipeEntries, Promise<void> | undefined>();

/** Load dataPipes if a `pipes` object holds a descriptor (the core can't: it stays synchronous, and without it). */
function loadDataPipes(pipes: PipeEntries | undefined): Promise<void> | undefined {
  if (!pipes) return undefined;
  if (dataPipesLoads.has(pipes)) return dataPipesLoads.get(pipes);
  const loading = Object.values(pipes).some(pipe => typeof pipe !== 'function')
    ? import('./pipes/dataPipes.js').then(() => { dataPipesLoads.set(pipes, undefined); })
    : undefined;
  dataPipesLoads.set(pipes, loading);
  return loading;
}

export async function assignFromAsync(
  target: any,
  pattern: Record<string, any>,
  options: AssignFromOptions,
  permissionProcessor?: PermissionProcessor
): Promise<any> {
  const loading = loadDataPipes(options.pipes);
  if (loading) await loading;
  // The built-in snippets:// protocol, when the options have snippets
  options = withSnippetProtocol(options, permissionProcessor);
  // First: expand looped substitution variables (${x}, ${y}, ${z})
  const expandedPattern = expandSubstitutions(pattern, options);

  // Categorize keys
  const { handlerKeys, normalPattern, idRefNormalKeys, idRefHandlerKeys, multiInvokeKeys, ternaryKeys, syncOpKeys } = categorizeKeys(expandedPattern);

  // Process ?= ternary and =& sync-op keys: both are synchronous by contract, so
  // delegate them to the sync assignFrom (same order as there: before normal keys).
  if (ternaryKeys.length > 0 || syncOpKeys.length > 0) {
    const syncPattern: Record<string, any> = {};
    for (const key of [...ternaryKeys, ...syncOpKeys]) syncPattern[key] = expandedPattern[key];
    assignFrom(target, syncPattern, options, permissionProcessor);
  }

  // Process normal keys via resolveValues + assignGingerly
  if (Object.keys(normalPattern).length > 0) {
    const resolved = await resolveValues(normalPattern, options.from, {
      withMethods: options.withMethods,
      aka: options.aka,
      akaMethods: options.akaMethods,
      substitutions: options.substitutions,
      protocols: options.protocols,
      root: target,
      fromStack: options.fromStack,
      pipes: options.pipes,
      permissionProcessor
    });

    // Recursively handle "..." spread keys at all nesting levels
    handleSpreads(resolved);

    assignGingerly(target, resolved, options, permissionProcessor);
  }

  // Process =* multi-invoke keys: call a withMethods method sitting at the base
  // path once per argument-list on the RHS (see assignFrom for the sync form).
  if (multiInvokeKeys && multiInvokeKeys.length > 0) {
    const { withMethods, aka, akaMethods, substitutions, protocols, from, fromStack, pipes } = options;
    for (const key of multiInvokeKeys) {
      const basePath = parseMultiInvokeCommand(key);
      if (basePath === null) continue;
      const callList = expandedPattern[key];
      if (!Array.isArray(callList)) {
        throw new Error(`assignFrom: multi-invoke command "${key}" requires an array of argument-lists`);
      }
      for (const rawArgs of callList) {
        const argList = Array.isArray(rawArgs) ? rawArgs : [rawArgs];
        const resolved = await resolveValues({ __args: argList }, from, {
          withMethods, aka, akaMethods, substitutions, protocols,
          root: target, fromStack, pipes, permissionProcessor
        });
        assignGingerly(target, { [basePath]: resolved.__args }, options, permissionProcessor);
      }
    }
  }

  // Process #[x] normal keys — resolve element, then apply remaining path + value
  if (idRefNormalKeys.length > 0 && (options.pin || options.at)) {
    const ids = { ...options.pin, ...options.at };
    const { resolveIdVariable, parseIdRef } = await import('./resolve/resolveIdRef.js');
    const { withMethods, aka, akaMethods, protocols, from, substitutions, fromStack, pipes } = options;
    for (const key of idRefNormalKeys) {
      const parsed = parseIdRef(key);
      if (!parsed) continue;

      const el = resolveIdVariable(parsed.varName, target, ids);
      if (!el) continue;

      const value = expandedPattern[key];
      if (parsed.remainingPath) {
        // Resolve the RHS value
        const resolvedValue = await resolveValues(
          { __v: value }, from,
          { withMethods, aka, akaMethods, substitutions, protocols, root: el, fromStack, pipes, permissionProcessor }
        );
        // Apply remaining path on the resolved element
        assignGingerly(el, { [parsed.remainingPath]: resolvedValue.__v }, options, permissionProcessor);
      } else {
        // No remaining path — resolve and assign directly to the element
        const resolvedValue = await resolveValues(
          typeof value === 'object' && value !== null ? value : { __v: value },
          from,
          { withMethods, aka, akaMethods, substitutions, protocols, root: el, fromStack, pipes, permissionProcessor }
        );
        if ('__v' in resolvedValue) {
          // Single value — can't assign to element root without a path
        } else {
          assignGingerly(el, resolvedValue, options, permissionProcessor);
        }
      }
    }
  }
  // Process handler commands ( =>) — the module is shared with (and cached by) the sync assignFrom
  if (handlerKeys.length > 0) {
    const loaded = loadHandlerCommands();
    const processHandlerCommands = typeof loaded === 'function' ? loaded : await loaded;
    await processHandlerCommands(target, handlerKeys, expandedPattern, options, permissionProcessor);
  }
  // Process #[x] handler keys — resolve element, then pass to handler processing
  if (idRefHandlerKeys.length > 0 && (options.pin || options.at)) {
    const ids = { ...options.pin, ...options.at };
    const { resolveIdVariable, parseIdRef } = await import('./resolve/resolveIdRef.js');
    const loaded = loadHandlerCommands();
    const processHandlerCommands = typeof loaded === 'function' ? loaded : await loaded;

    for (const key of idRefHandlerKeys) {
      const parsed = parseIdRef(key);
      if (!parsed) continue;

      const el = resolveIdVariable(parsed.varName, target, ids);
      if (!el) continue;

      // Build a synthetic key for processHandlerCommands:
      // The resolved element becomes the target, remaining path is the LHS
      const syntheticKey = parsed.remainingPath
        ? `${parsed.remainingPath} =>`
        : ' =>';

      const syntheticPattern: Record<string, any> = {
        [syntheticKey]: expandedPattern[key]
      };

      await processHandlerCommands(el,[syntheticKey], syntheticPattern, options, permissionProcessor);
    }
  }

  // Process inferred assignments — dynamically imported only when option is present
  if (options.infer) {
    const { processInferredAssignments } = await import('./inferredAssignments.js');
    await processInferredAssignments(target, options.from, options.infer);

    // Set up MutationObserver for new matching elements if beVigilant
    if (options.infer.beVigilant) {
      if (!options.signal) {
        throw new Error('assignFrom: infer.beVigilant requires options.signal (AbortSignal) for cleanup');
      }
      const { setupVigilantObserver } = await import('./utils/beVigilant.js');
      setupVigilantObserver(target, options.from, options.infer, options.signal);
    }
  }

  // Process bulk enhancements — dynamically imported only when option is present
  if (options.enhance && options.enhance.length > 0) {
    const { enhanceAll } = await import('./enhanceAll.js');
    await enhanceAll(target, options.enhance, permissionProcessor);
  }

  // Enhance on first interaction — resolves once the listeners are attached
  if (options.enhanceOn && options.enhanceOn.length > 0 && isEventRoot(target)) {
    const { enhanceOn } = await import('./enhanceOn.js');
    await enhanceOn(target, options.enhanceOn, { signal: options.signal, permissionProcessor });
  }

  return target;
}
