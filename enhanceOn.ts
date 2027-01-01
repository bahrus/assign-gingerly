/**
 * enhanceOn.ts — spawn an enhancement on first interaction.
 *
 * Many enhancements only ever react to events. For those, the first event can
 * be the discovery: one capture-phase listener per event type on a root
 * (document, shadow root, or element). When an event comes from inside an
 * element that matches the enhancement's selector and isn't enhanced yet, the
 * enhancement is spawned there and handed the event. No observer, nothing
 * loaded until the user interacts, and content added later is covered.
 *
 * Dynamically imported by assignGingerly / assignFrom when the `enhanceOn`
 * option is present, or used standalone.
 *
 * @example
 * import { enhanceOn } from 'assign-gingerly/enhanceOn.js';
 *
 * const controller = new AbortController();
 * await enhanceOn(document, [
 *     { emc: 'be-selective/emc.json', event: ['click', 'focusin'] },
 * ], { signal: controller.signal });
 */

import { loadEMC, resolveAndRegister } from './enhanceAll.js';
import type {
    EnhanceOnConfig,
    EnhanceOnOptions,
    SpawnEventRecord,
    SpawnOnEvent,
} from './types/assign-gingerly/types.js';

type Locate = NonNullable<SpawnOnEvent['locate']>;

/** Marks an element whose enhancement has been handled (spawned, refused or failed). */
const DONE = Symbol('done');

/** One resolved config: the EMC, the page's overrides applied. */
interface Entry {
    emcPath: string;
    enhConfig: any;
    customData: any;
    matching: string;
    handOff: string | undefined;
    /** Per element: the events waiting for the instance, or DONE */
    states: WeakMap<Element, SpawnEventRecord[] | typeof DONE>;
    /** The registry item, once the spawn module has loaded (memoized) */
    registering?: Promise<any>;
    /** Set once an error has been logged, so it's logged once per EMC */
    logged: boolean;
    /** Set once a missing hand-off method has been warned about */
    warnedHandOff: boolean;
}

/**
 * Listen on `root` for the events that start each configured enhancement, and
 * spawn it on the matching element the first time one of them arrives.
 *
 * Resolves once the EMCs are loaded and the listeners attached. Rejects if an
 * EMC path isn't allowed or an EMC has no enhConfig (as enhanceAll does).
 *
 * @param root - Where to listen: a document, a shadow root or an element.
 *   Elements are matched in the root's own tree, so a shadow root that wants the
 *   behavior calls enhanceOn on itself.
 * @param configs - One entry per enhancement
 * @param options - `signal` removes the listeners; without it they stay for the
 *   life of the page
 */
export async function enhanceOn(
    root: Document | DocumentFragment | Element,
    configs: EnhanceOnConfig[],
    options: EnhanceOnOptions = {}
): Promise<void> {
    const { signal, permissionProcessor } = options;
    if (signal?.aborted) return;

    // Event type → the entries it can start, each with how to locate the match
    const byType = new Map<string, Array<{ entry: Entry; locate: Locate }>>();

    for (const config of configs) {
        const emc = await loadEMC(config.emc, permissionProcessor, 'enhanceOn');
        const { enhConfig, customData } = emc;
        const spawnOn = enhConfig.spawnOn ?? {};
        const events = normalizeEvents(config.event ?? spawnOn.events);
        if (events.length === 0) {
            console.error(
                `enhanceOn: no events for EMC "${config.emc}". ` +
                `Give "event" in the config, or "spawnOn.events" in the EMC's enhConfig.`
            );
            continue;
        }
        const entry: Entry = {
            emcPath: config.emc,
            enhConfig,
            customData,
            matching: config.matching ?? enhConfig.matching ?? '*',
            handOff: config.handOff ?? spawnOn.handOff,
            states: new WeakMap(),
            logged: false,
            warnedHandOff: false,
        };
        for (const { type, locate = 'closest' } of events) {
            const list = byType.getOrInsertComputed(type, () => []);
            list.push({ entry, locate });
        }
        if ((config.preload ?? spawnOn.preload) === 'idle') {
            whenIdle(() => {
                if (!signal?.aborted) register(entry, root).catch(() => {});
            });
        }
    }

    if (signal?.aborted) return;
    for (const [type, list] of byType) {
        root.addEventListener(type, (event: Event) => {
            // Capture now: after dispatch, composedPath() is [] and currentTarget is null
            const origin = event.composedPath()[0] ?? event.target!;
            const target = event.target;
            for (const { entry, locate } of list) {
                onEvent(entry, locate, event, origin, target, root);
            }
        }, { capture: true, signal });
    }
}

/**
 * Normalize `event` / `spawnOn.events` to a list of SpawnOnEvent, one per type
 * (a later entry for the same type wins).
 */
function normalizeEvents(events: EnhanceOnConfig['event']): SpawnOnEvent[] {
    if (events === undefined || events === null) return [];
    const list = Array.isArray(events) ? events : [events];
    const byType = new Map<string, SpawnOnEvent>();
    for (const item of list) {
        const event = typeof item === 'string' ? { type: item } : item;
        if (event?.type) byType.set(event.type, event);
    }
    return [...byType.values()];
}

function whenIdle(fn: () => void): void {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(fn);
    else setTimeout(fn, 0);
}

/** Load the spawn module and register it (once per entry). Null if it couldn't be. */
function register(entry: Entry, root: Node): Promise<any> {
    entry.registering ??= resolveAndRegister(entry.enhConfig, entry.customData, root);
    return entry.registering;
}

function logOnce(entry: Entry, message: string, error?: unknown): void {
    if (entry.logged) return;
    entry.logged = true;
    console.error(`enhanceOn: ${message} (EMC "${entry.emcPath}")`, ...(error === undefined ? [] : [error]));
}

function onEvent(
    entry: Entry,
    locate: Locate,
    event: Event,
    origin: EventTarget,
    target: EventTarget | null,
    root: Node
): void {
    const start = target instanceof Element ? target : (target as Node | null)?.parentElement ?? null;
    if (!start) return;
    if (locate === 'static') {
        // The class decides, so it has to be loaded first
        register(entry, root).then(registryItem => {
            const SpawnClass = registryItem?.spawn;
            if (typeof SpawnClass?.locate !== 'function') {
                logOnce(entry, `locate: "static" needs a static locate(target, matching, root) on the spawn class`);
                return;
            }
            const matched = SpawnClass.locate(start, entry.matching, root);
            if (matched instanceof Element && root.contains(matched)) {
                take(entry, matched, { event, origin, matched }, root);
            }
        }, error => logOnce(entry, 'could not load the spawn module', error));
        return;
    }
    const matched = locate === 'byIdrefs'
        ? locateByIdrefs(start, entry.matching, root)
        : closestInRoot(start, entry.matching, root);
    if (matched) take(entry, matched, { event, origin, matched }, root);
}

/** `closest(matching)`, but only inside the root (an element root has ancestors). */
function closestInRoot(el: Element, matching: string, root: Node): Element | null {
    const matched = el.closest(matching);
    return matched && root.contains(matched) ? matched : null;
}

function matchOrClosest(el: Element, matching: string, root: Node): Element | null {
    return el.matches(matching) && root.contains(el) ? el : closestInRoot(el, matching, root);
}

/**
 * For events outside the group, e.g. beforematch on a hidden panel: closest
 * first, then ARIA relationships. The elements the target's aria-labelledby
 * names, then the elements whose aria-controls names the target's id.
 */
function locateByIdrefs(el: Element, matching: string, root: Node): Element | null {
    const near = closestInRoot(el, matching, root);
    if (near) return near;
    const scope = root as Document | DocumentFragment | Element;
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
        for (const id of labelledBy.split(/\s+/)) {
            if (!id) continue;
            const label = scope.querySelector(`#${CSS.escape(id)}`);
            const matched = label && matchOrClosest(label, matching, root);
            if (matched) return matched;
        }
    }
    const { id } = el;
    if (id) {
        for (const controller of scope.querySelectorAll(`[aria-controls~="${CSS.escape(id)}"]`)) {
            const matched = matchOrClosest(controller, matching, root);
            if (matched) return matched;
        }
    }
    return null;
}

/**
 * An event for `matched`: start its enhancement, queue it while the instance
 * isn't ready, or ignore it once the instance has its own listeners.
 */
function take(entry: Entry, matched: Element, record: SpawnEventRecord, root: Node): void {
    const state = entry.states.get(matched);
    if (state === DONE) return;
    if (state) {
        state.push(record);
        return;
    }
    const queue = [record];
    entry.states.set(matched, queue);
    spawnAndHandOff(entry, matched, queue, root);
}

async function spawnAndHandOff(entry: Entry, el: Element, queue: SpawnEventRecord[], root: Node): Promise<void> {
    const { states } = entry;
    try {
        const registryItem = await register(entry, root);
        if (!registryItem) {
            logOnce(entry, 'could not load or register the spawn module');
            return;
        }
        const { enhKey, spawn: SpawnClass, lifecycleKeys } = registryItem;
        const enh = (el as any).enh;
        if (!enh) {
            logOnce(entry, `element.enh isn't available; import 'assign-gingerly/object-extension.js'`);
            return;
        }
        // Enhanced by something else already (be-hive, say): it has its own listeners
        if (enhKey && enh[enhKey] instanceof SpawnClass) return;

        const instance = enh.get(registryItem);
        if (instance === undefined) return; // canSpawn said no

        const resolvedKey = lifecycleKeys === true ? 'resolved' : lifecycleKeys?.resolved;
        if (resolvedKey !== undefined) await enh.whenResolved(registryItem);

        // From here on, the instance's own listeners take over
        states.set(el, DONE);
        const { handOff } = entry;
        if (!handOff) return;
        const method = instance[handOff];
        if (typeof method !== 'function') {
            if (!entry.warnedHandOff) {
                entry.warnedHandOff = true;
                console.warn(`enhanceOn: the instance has no "${handOff}" method, so the triggering events are dropped (EMC "${entry.emcPath}")`);
            }
            return;
        }
        for (const record of queue) method.call(instance, record);
    } catch (error) {
        logOnce(entry, 'spawning failed', error);
    } finally {
        states.set(el, DONE);
    }
}
