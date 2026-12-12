/**
 * getValues.ts — Synchronous value resolution for path strings.
 * 
 * The synchronous counterpart to resolveValues. Resolves `?.`-prefixed path
 * strings against a source object, with support for withMethods, aka aliases,
 * synchronous protocols, arrays, and nested plain objects.
 * 
 * For async protocol handlers, use resolveValues instead.
 * 
 * @example
 * import { getValues, getValue } from 'assign-gingerly/getValues.js';
 * 
 * const result = getValues({
 *     name: '?.user?.name',
 *     greeting: '?.messages?.hello',
 *     count: 42
 * }, source, { withMethods: ['querySelector'], aka: { q: 'querySelector' } });
 */

import type { GetValuesOptions, ParsedProtocolRef, PermissionProcessor, PipeEntries, Pipes, SyncProtocolHandlers } from '../types/assign-gingerly/types.js';

export function normalizeAliasOptions(options?: {
    aka?: Record<string, string>;
    akaMethods?: Record<string, string>;
    withMethods?: string[] | Set<string>;
}): { aliasMap: Map<string, string>; withMethods: Set<string> | undefined } {
    const aliasMap = new Map<string, string>();

    if (options?.aka) {
        for (const [alias, target] of Object.entries(options.aka)) {
            if (alias.includes(' ') || alias.includes('`')) {
                throw new Error(`Invalid alias '${alias}': aliases cannot contain space or backtick characters`);
            }
            aliasMap.set(alias, target);
        }
    }

    if (options?.akaMethods) {
        for (const [alias, target] of Object.entries(options.akaMethods)) {
            if (alias.includes(' ') || alias.includes('`')) {
                throw new Error(`Invalid alias '${alias}': aliases cannot contain space or backtick characters`);
            }
            aliasMap.set(alias, target);
        }
    }

    const withMethods = options?.withMethods
        ? options.withMethods instanceof Set
            ? new Set(options.withMethods)
            : new Set(options.withMethods)
        : options?.akaMethods
            ? new Set<string>()
            : undefined;

    if (options?.akaMethods) {
        for (const target of Object.values(options.akaMethods)) {
            withMethods?.add(target);
        }
    }

    return { aliasMap, withMethods };
}

/**
 * Check whether a method name is listed in withMethods and is not restricted
 * by the permission processor. Restricted methods are treated as non-method
 * property names so they fall through to normal access.
 */
function isAllowedMethod(
    methodName: string,
    withMethods: Set<string> | undefined,
    permissionProcessor?: PermissionProcessor
): boolean {
    return !!withMethods && withMethods.has(methodName) && !permissionProcessor?.checkRestrictedMethod(methodName);
}

/**
 * Apply alias substitutions to a path string.
 * Replaces complete tokens between `?.` delimiters with their aliased values.
 */
export function applyAliases(path: string, aliasMap: Map<string, string>): string {
    if (aliasMap.size === 0) return path;
    const parts = path.split('?.');
    const substituted = parts.map(part => aliasMap.get(part) ?? part);
    return substituted.join('?.');
}

/**
 * Apply value substitutions to a path string.
 * Replaces complete tokens between `?.` delimiters with their resolved values.
 * Substitutions are applied before aliases.
 */
function applySubstitutions(path: string, substitutionMap?: Map<string, string>): string {
    if (!substitutionMap || substitutionMap.size === 0) return path;
    const parts = path.split('?.');
    const substituted = parts.map(part => substitutionMap.get(part) ?? part);
    return substituted.join('?.');
}

/**
 * Resolve substitution values declared in options.substitutions.
 * Each substitution path is resolved against the source object without
 * applying substitutions itself, to avoid infinite recursion.
 * Resolved values must be strings and must not contain `?.`.
 */
function resolveSubstitutions(
    substitutions: Record<string, string> | undefined,
    source: any,
    options: GetValuesOptions | undefined
): Map<string, string> {
    const map = new Map<string, string>();
    if (!substitutions) return map;

    for (const [name, path] of Object.entries(substitutions)) {
        // Resolve the substitution path against the source, but do not apply
        // substitutions to that path. Root references ($0, $root, $parent) are also
        // disabled for substitution paths so values are sourced from `from` only.
        const resolved = getValue(
            path,
            source,
            options
                ? { ...options, substitutions: undefined, root: undefined, fromStack: undefined }
                : undefined
        );
        if(resolved === null || typeof resolved === 'undefined') continue;
        if (typeof resolved !== 'string') {
            throw new Error(
                `Substitution '${name}' must resolve to a string, got ${typeof resolved}`
            );
        }
        if (resolved.includes('?.')) {
            throw new Error(
                `Substitution '${name}' resolved to a string containing '?.', which would alter the path structure: '${resolved}'`
            );
        }
        map.set(name, resolved);
    }
    return map;
}

/**
 * `from`-stack reference tokens:
 * - '$root'   → the outermost `from` (`fromStack[0]`), or `from` itself when there's no stack.
 * - '$parent' → the enclosing `from` (`fromStack.at(-1)`), or undefined when there's no stack.
 */
const ROOT_REF = '$root';
const PARENT_REF = '$parent';

/**
 * Return the `from`-stack token a string starts with (the whole string, or followed by `?.`).
 */
function fromStackToken(path: string): typeof ROOT_REF | typeof PARENT_REF | undefined {
    for (const token of [ROOT_REF, PARENT_REF] as const) {
        if (path.startsWith(token) && (path.length === token.length || path.startsWith('?.', token.length))) {
            return token;
        }
    }
    return undefined;
}

/**
 * Whether a string is a `$root` / `$parent` reference (the whole string, or followed by `?.`).
 */
export function isFromStackReference(value: string): boolean {
    return fromStackToken(value) !== undefined;
}

/**
 * Whether a string is a root reference: `$0`, `$root` or `$parent`.
 */
function isRootReference(value: string): boolean {
    return value.startsWith('$0') || fromStackToken(value) !== undefined;
}

/**
 * Resolve a special root-reference token at the start of a string.
 * '$0' refers to the first argument passed to assignFrom / resolveValues;
 * '$root' / '$parent' refer to entries of `options.fromStack`.
 */
function resolveRootReference(path: string, source: any, options: GetValuesOptions | undefined): { source: any; path: string } | null {
    if (path === '$0') return { source: options?.root ?? source, path: '' };
    if (path.startsWith('$0?.')) return { source: options?.root ?? source, path: path.substring(4) };
    const token = fromStackToken(path);
    if (token === undefined) return null;
    const fromStack = options?.fromStack;
    const refSource = token === ROOT_REF
        ? (fromStack?.length ? fromStack[0] : source)
        : fromStack?.[fromStack.length - 1];
    return { source: refSource, path: path.substring(token.length) };
}

/**
 * Path cache for parsed path strings.
 * Avoids re-splitting the same path on repeated calls.
 */
const pathCache = new Map<string, string[]>();

/**
 * Parse a `?.`-delimited path string into segments, with caching.
 */
function parseCachedPath(path: string): string[] {
    let parts = pathCache.get(path);
    if (!parts) {
        parts = path.split('?.').filter(p => p.length > 0);
        pathCache.set(path, parts);
    }
    return parts;
}

/**
 * Whether a path segment names a registered pipe.
 */
function isPipe(part: string, pipes: PipeEntries | undefined): boolean {
    return !!pipes && Object.hasOwn(pipes, part);
}

/**
 * dataPipes, once pipes/dataPipes.js is loaded (it registers itself here), so the core doesn't import it: a
 * `pipes` entry may be a descriptor, but only pages that use one pay for the module.
 */
let makePipes: ((entries: PipeEntries) => Pipes) | undefined;

export function registerPipeMaker(maker: (entries: PipeEntries) => Pipes): void {
    makePipes = maker;
}

/** A pipes object's functions, made once: per object, so a chain still reaches its siblings. */
const madePipes = new WeakMap<PipeEntries, Pipes>();

/** The function for a `pipes` entry that's a descriptor. */
function makePipe(pipes: PipeEntries, name: string): (value: any) => any {
    let made = madePipes.get(pipes);
    if (!made) {
        if (!makePipes) {
            throw new Error(`assign-gingerly: the pipe "${name}" is a descriptor, and dataPipes isn't loaded: import 'assign-gingerly/pipes/dataPipes.js', or use assignFromAsync, which loads it`);
        }
        made = makePipes(pipes);
        madePipes.set(pipes, made);
    }
    return made[name];
}

/**
 * Navigate a path against a source object, optionally calling methods and pipes.
 * Returns the resolved value at the end of the path.
 */
function navigatePath(
    source: any,
    parts: string[],
    withMethods: Set<string> | undefined,
    permissionProcessor?: PermissionProcessor,
    pipes?: PipeEntries
): any {
    let current = source;
    let i = 0;

    while (i < parts.length) {
        if (current == null) return current;

        const rawPart = parts[i];

        // A registered pipe is called with the current value — it takes precedence
        // over a property of the same name, and never consumes the next segment.
        if (isPipe(rawPart, pipes)) {
            // Detached call: `this` is undefined, not the pipes map
            const pipe = pipes![rawPart];
            current = (typeof pipe === 'function' ? pipe : makePipe(pipes!, rawPart))(current);
            i++;
            continue;
        }

        // A trailing | forces a zero-argument method call: 'toLocaleString|' calls
        // toLocaleString() without consuming the next segment. Only applies to
        // names listed in withMethods; otherwise | is part of a literal key.
        const isZeroArg = rawPart.endsWith('|')
            && isAllowedMethod(rawPart.slice(0, -1), withMethods, permissionProcessor);
        const part = isZeroArg ? rawPart.slice(0, -1) : rawPart;

        if (isZeroArg || isAllowedMethod(part, withMethods, permissionProcessor)) {
            const method = current[part];
            if (typeof method === 'function') {
                const nextPart = parts[i + 1];
                // Consecutive methods (including a |-marked next segment) or a
                // following pipe mean a zero-arg call; otherwise the next segment
                // is the string argument.
                const nextIsMethod = nextPart !== undefined
                    && (isAllowedMethod(nextPart, withMethods, permissionProcessor)
                        || (nextPart.endsWith('|') && isAllowedMethod(nextPart.slice(0, -1), withMethods, permissionProcessor))
                        || isPipe(nextPart, pipes));
                if (!isZeroArg && nextPart !== undefined && !nextIsMethod) {
                    current = method.call(current, nextPart);
                    i += 2;
                } else {
                    current = method.call(current);
                    i++;
                }
            } else {
                current = current[part];
                i++;
            }
        } else {
            current = current[rawPart];
            i++;
        }
    }

    return current;
}

/**
 * Whether a string carries a protocol prefix (contains `://`).
 *
 * Exported as the single source of truth for the outer USL grammar, so
 * downstream packages (and resolveValues) don't re-implement the check.
 */
export function hasProtocol(value: string): boolean {
    return value.includes('://');
}

/**
 * Split a protocol-prefixed value string into its outer-grammar parts:
 * `‹protocol›://‹key›?.‹path›`.
 *
 * - `protocol` is the text before `://` (`''` when there is no `://`).
 * - `key` is the text between `://` and the first `?.` (or end of string).
 * - `path` is the `?.`-onward remainder (starting with `?.`), or `null`.
 *
 * Pure string parsing — no handler lookup, no resolution. Shared by the sync
 * (`getProtocolValue`) and async (`resolveProtocolValue`) resolvers.
 */
export function parseProtocolRef(value: string): ParsedProtocolRef {
    const protoEnd = value.indexOf('://');
    if (protoEnd === -1) return { protocol: '', key: value, path: null };
    const protocol = value.substring(0, protoEnd);
    const rest = value.substring(protoEnd + 3);
    const pathStart = rest.indexOf('?.');
    const key = pathStart === -1 ? rest : rest.substring(0, pathStart);
    const path = pathStart === -1 ? null : rest.substring(pathStart);
    return { protocol, key, path };
}

/**
 * Whether a value is a plain object (prototype is `Object.prototype` or `null`),
 * as opposed to an array, a class instance, or a primitive. Used to decide
 * whether a nested value should be recursed into as a pattern.
 */
export function isPlainObject(value: any): boolean {
    if (!value || typeof value !== 'object') return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/**
 * Whether a pattern entry is a ` +=` event-binding config (`'<lhs> +=': { on, … }`).
 * Its assignment vectors (`fromLHS`, `fromHost`, `fromEvent`, static keys) are resolved
 * when the event fires, not now — only its `get` block is resolved at bind time.
 */
export function isEventBinding(key: string, value: any): boolean {
    return key.endsWith(' +=') && isPlainObject(value) && 'on' in value;
}

/**
 * Detect a leading run of `!` characters used as a boolean coercion / negation
 * marker (`!` = negate, `!!` = coerce to boolean, `!!!` = negate, …). Returns the
 * count and the remaining string, or null when the value does not start with `!`.
 *
 * The marker is only *honored* when the remainder is itself a resolvable
 * reference (see `looksLikeReference`); otherwise the original string is a plain
 * literal — e.g. a CSS `!important` passes through untouched.
 */
function parseNegationMarker(value: string): { count: number; rest: string } | null {
    let count = 0;
    while (count < value.length && value.charCodeAt(count) === 33 /* '!' */) count++;
    if (count === 0) return null;
    return { count, rest: value.slice(count) };
}

/**
 * Whether a string should be resolved as a value reference rather than kept as a
 * literal: a `?.` path, a root reference (`$0`, `$root`, `$parent`), or a recognized protocol.
 */
function looksLikeReference(
    value: string,
    protocols: SyncProtocolHandlers | undefined
): boolean {
    return value.startsWith('?.')
        || isRootReference(value)
        || (!!protocols && hasProtocol(value));
}

/**
 * Whether getValues would resolve this string (a `?.` path, root reference, protocol,
 * or a `!`-negation of one) rather than pass it through as a literal.
 */
export function isReferenceString(value: string, protocols?: SyncProtocolHandlers): boolean {
    if (value.charCodeAt(0) === 33 /* '!' */) {
        const neg = parseNegationMarker(value);
        return neg !== null && looksLikeReference(neg.rest, protocols);
    }
    return looksLikeReference(value, protocols);
}

/**
 * Resolve a single reference string (`?.` path, root ref, or protocol) to
 * its value. Callers must confirm `looksLikeReference(value)` first.
 */
function resolveReferenceString(
    value: string,
    source: any,
    aliasMap: Map<string, string>,
    withMethods: Set<string> | undefined,
    protocols: SyncProtocolHandlers | undefined,
    options: GetValuesOptions | undefined,
    substitutionMap: Map<string, string> | undefined
): any {
    const permissionProcessor = options?.permissionProcessor;
    if (value.startsWith('?.')) {
        const substituted = applySubstitutions(value, substitutionMap);
        const aliased = applyAliases(substituted, aliasMap);
        const parts = parseCachedPath(aliased);
        return parts.length === 0 ? source : navigatePath(source, parts, withMethods, permissionProcessor, options?.pipes);
    }
    if (isRootReference(value)) {
        const rootRef = resolveRootReference(value, source, options);
        if (rootRef === null) return source;
        const substitutedPath = applySubstitutions(rootRef.path, substitutionMap);
        const aliased = applyAliases(substitutedPath, aliasMap);
        const normalizedPath = aliased.startsWith('?.') ? aliased : (aliased ? `?.${aliased}` : '?.');
        const parts = parseCachedPath(normalizedPath);
        return parts.length === 0 ? rootRef.source : navigatePath(rootRef.source, parts, withMethods, permissionProcessor, options?.pipes);
    }
    // protocol — looksLikeReference already ensured protocols is defined
    return getProtocolValue(value, protocols!, options);
}

/**
 * Resolve a string RHS value: a reference (`?.` / `$0` / protocol), a
 * `!`-prefixed coercion/negation of a reference, or a plain literal.
 */
function resolveStringValue(
    value: string,
    source: any,
    aliasMap: Map<string, string>,
    withMethods: Set<string> | undefined,
    protocols: SyncProtocolHandlers | undefined,
    options: GetValuesOptions | undefined,
    substitutionMap: Map<string, string> | undefined
): any {
    // A leading `!` run can only be a coercion/negation marker or a literal —
    // no `?.` path, `$0` ref, or protocol name starts with `!`. Check it first so
    // `hasProtocol` inside `looksLikeReference` can't misread `!!proto://x`.
    if (value.charCodeAt(0) === 33 /* '!' */) {
        const neg = parseNegationMarker(value);
        if (neg !== null && looksLikeReference(neg.rest, protocols)) {
            let resolved = resolveReferenceString(neg.rest, source, aliasMap, withMethods, protocols, options, substitutionMap);
            for (let i = 0; i < neg.count; i++) resolved = !resolved;
            return resolved;
        }
        return value;
    }
    if (looksLikeReference(value, protocols)) {
        return resolveReferenceString(value, source, aliasMap, withMethods, protocols, options, substitutionMap);
    }
    return value;
}

/**
 * Resolve one RHS string the way `getValues` resolves a string value: a `?.`
 * path, a root reference (`$0`, `$root`, `$parent`), a protocol, or a `!` / `!!`
 * marker in front of any of those. Anything else is returned unchanged.
 *
 * For callers that resolve elements one at a time (e.g. the ` ?=` ternary),
 * so that every RHS position accepts the same references.
 */
export function resolveRHSString(
    value: string,
    source: any,
    options?: GetValuesOptions
): any {
    const protocols = options?.protocols;
    // Literals (the common case for result strings) skip alias / substitution setup
    if (!isReferenceString(value, protocols)) return value;
    const { aliasMap, withMethods } = normalizeAliasOptions(options);
    const substitutionMap = resolveSubstitutions(options?.substitutions, source, options);
    return resolveStringValue(value, source, aliasMap, withMethods, protocols, options, substitutionMap);
}

/**
 * Resolve a protocol-prefixed value synchronously.
 */
function getProtocolValue(
    value: string,
    protocols: SyncProtocolHandlers,
    options?: GetValuesOptions
): any {
    const { protocol, key, path } = parseProtocolRef(value);

    const handler = protocols[protocol];
    if (!handler) return value; // not a recognized protocol

    const resolved = handler(key);

    if (path) {
        return getValue(path, resolved, options);
    }
    return resolved;
}

/**
 * Resolve path strings and protocols within an array (synchronous).
 * Recurses into nested arrays and plain objects.
 */
function getArray(
    arr: any[],
    source: any,
    aliasMap: Map<string, string>,
    withMethods: Set<string> | undefined,
    protocols: SyncProtocolHandlers | undefined,
    options?: GetValuesOptions,
    substitutionMap?: Map<string, string>
): any[] {
    const result: any[] = [];
    for (const item of arr) {
        if (typeof item === 'string') {
            result.push(resolveStringValue(item, source, aliasMap, withMethods, protocols, options, substitutionMap));
        } else if (Array.isArray(item)) {
            result.push(getArray(item, source, aliasMap, withMethods, protocols, options, substitutionMap));
        } else if (item && typeof item === 'object') {
            result.push(isPlainObject(item) ? getValues(item, source, options) : item);
        } else {
            result.push(item);
        }
    }
    return result;
}

/**
 * Synchronously resolve RHS path strings in a pattern object against a source object.
 * 
 * Any value that is a string starting with `?.` is treated as a path
 * and resolved against the source object. Non-string values and strings
 * not starting with `?.` pass through unchanged.
 * 
 * @param pattern - Object whose RHS values may contain `?.` path strings
 * @param source - Object to resolve paths against
 * @param options - Optional withMethods, aka, and synchronous protocols
 * @returns New object with path strings replaced by resolved values
 */
export function getValues(
    pattern: Record<string, any>,
    source: any,
    options?: GetValuesOptions
): Record<string, any> {
    const { aliasMap, withMethods } = normalizeAliasOptions(options);
    const substitutionMap = resolveSubstitutions(options?.substitutions, source, options);

    const protocols = options?.protocols;

    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(pattern)) {
        if (typeof value === 'string') {
            result[key] = resolveStringValue(value, source, aliasMap, withMethods, protocols, options, substitutionMap);
        } else if (Array.isArray(value)) {
            result[key] = getArray(value, source, aliasMap, withMethods, protocols, options, substitutionMap);
        } else if (isEventBinding(key, value)) {
            // Event-time vectors stay unresolved; only the bind-time `get` block resolves now
            const { get } = value;
            result[key] = isPlainObject(get) ? { ...value, get: getValues(get, source, options) } : value;
        } else if (typeof value === 'object' && value !== null) {
            result[key] = isPlainObject(value) ? getValues(value, source, options) : value;
        } else {
            result[key] = value;
        }
    }
    return result;
}

/**
 * Synchronously resolve a single `?.`-delimited path string against a source object.
 * 
 * @param path - A `?.`-delimited path string (e.g., '?.user?.name')
 * @param source - Object to resolve the path against
 * @param options - Optional withMethods and aka
 * @returns The resolved value, or undefined if any segment is nullish
 */
export function getValue(
    path: string,
    source: any,
    options?: GetValuesOptions
): any {
    // Leading `!` run: coerce/negate the resolved reference (`!` negate, `!!` boolean, …).
    // Only honored in front of a `?.` path or root reference — otherwise literal.
    const neg = parseNegationMarker(path);
    if (neg !== null && (neg.rest.startsWith('?.') || isRootReference(neg.rest))) {
        let resolved = getValue(neg.rest, source, options);
        for (let i = 0; i < neg.count; i++) resolved = !resolved;
        return resolved;
    }

    const rootRef = resolveRootReference(path, source, options);
    if (rootRef) {
        path = rootRef.path;
        source = rootRef.source;
    } else if (!path.startsWith('?.')) {
        return path;
    }

    const substitutionMap = resolveSubstitutions(options?.substitutions, source, options);

    const substituted = applySubstitutions(path, substitutionMap);
    let aliased = substituted;
    const { aliasMap } = normalizeAliasOptions(options);
    if (aliasMap.size > 0) {
        aliased = applyAliases(substituted, aliasMap);
    }

    const normalizedPath = aliased.startsWith('?.') ? aliased : (aliased ? `?.${aliased}` : '?.');
    const parts = parseCachedPath(normalizedPath);
    if (parts.length === 0) return source;

    const { withMethods } = normalizeAliasOptions(options);
    const permissionProcessor = options?.permissionProcessor;

    return navigatePath(source, parts, withMethods, permissionProcessor, options?.pipes);
}
