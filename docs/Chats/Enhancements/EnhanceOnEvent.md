# Enhance on event: spawning an enhancement on first interaction

## Background

[tree-mui](https://github.com/bahrus/tree-mui) builds MUI-like components from HTML and CSS. A few of them need a little behavior, which now ships as enhancements. The first is [be-selective](https://github.com/bahrus/be-selective): it moves a single selection around a group (tabs, a nav list, a listbox). The discussion is in tree-mui's [Chats/PackagingBehavior.md](https://github.com/bahrus/tree-mui/blob/baseline/Chats/PackagingBehavior.md).

Today there are two ways to attach an enhancement, and neither is quite right for this:

| Way | How it finds elements | Problem |
|---|---|---|
| The attribute, through be-hive and mount-observer | A MutationObserver, from page load on | An observer runs for the whole life of the page, just to find a few tab lists. And the attribute name is library-specific, not semantic |
| `enhanceAll(target, [{emc, matching}])` | One `querySelectorAll` | One pass only, so content added later is missed. And see the two gaps below |

The idea: many enhancements only ever *react* to events. be-selective does nothing until a click, a focus, or a find-in-page match. For those, **the first event can be the discovery**:

- One listener per event type on a root (document or shadow root).
- When an event comes from inside an element that matches a selector and isn't enhanced yet, spawn the enhancement there and hand it the event.
- No observer, nothing loaded until the user interacts, and content added later is covered for free.

## Two gaps in enhanceAll found along the way

Both were found while trying `enhanceAll` with be-selective in tree-mui (Chrome 161, assign-gingerly 0.0.115). The new function would share this code, so they're worth fixing first or together.

### Gap 1: customData is dropped

`resolveAndRegister` builds the registry item from `spawn`, `enhKey` and `withAttrs` only. The EMC's `customData` (roundabout's actions, weakRef, propagate) never reaches the spawned instance.

be-selective reads `ctx.emc.customData` in `init`. Without it, roundabout has no `hydrate` action, so the instance is created but never hydrates:

| Test page | Result |
|---|---|
| `enhanceAll(document.body, [{emc: 'be-selective/emc.json', matching: '[role=tablist]'}])` | Resolves without error. The panel tab stop isn't set, and a click on a tab changes nothing |
| The same, after `defBeSelective(document.body)` has registered the config | Works: the panel gets tabindex=0, and a click chooses the tab |

be-selective's `def.js` works around this by hand, with the comment "the registry only stores enhConfig, not the full emc":

```js
enhConfig.spawn = BeSelective;
enhConfig.customData = emc.customData;
enhancementRegistry.push(enhConfig);
```

Suggested fix: register the whole `enhConfig` plus `customData` (spread `enhConfig`, then set `spawn` to the resolved class and `customData` to `emc.customData`), so the registry item matches what def.js and be-hive produce.

### Gap 2: `parse: true` is still "Phase II"

Without parsing, options in the markup are ignored. For example, `be-selective-follows-focus` on a tablist does nothing when the enhancement is spawned by `enhanceAll`. The new function needs parsing, so that semantic matching (`[role=tablist]`) and markup options can work together:

```html
<div role=tablist be-selective-follows-focus>
```

## The proposal: `enhanceOn`

### 1. Standalone call

```js
import { enhanceOn } from 'assign-gingerly/enhanceOn.js';

const controller = new AbortController();
enhanceOn(document, [
    { emc: 'be-selective/emc.json' }
], { signal: controller.signal });
```

Everything else comes from the EMC (section 2). The config passed in is plain JSON.

### 2. What the enhancement's EMC declares

The enhancement author knows which events matter, so the EMC carries the defaults. `matching` is already read by `enhanceAll`. `spawnOn` is new.

```json
{
    "enhConfig": {
        "enhKey": "beSelective",
        "spawn": "be-selective/be-selective.js",
        "matching": "[role=tablist]:not([be-selective=off]), [role=listbox]:not([aria-multiselectable=true]):not([be-selective=off]), [be-selective]:not([be-selective=off])",
        "spawnOn": {
            "events": [
                "click",
                "focusin",
                { "type": "beforematch", "locate": "byIdrefs" }
            ],
            "handOff": "takeSpawnEvent",
            "preload": "idle"
        },
        "withAttrs": {
            "base": "be-selective",
            "followsFocus": "${base}-follows-focus",
            "_followsFocus": { "instanceOf": "Boolean" }
        }
    },
    "customData": { "...": "as now" }
}
```

| Field | Meaning |
|---|---|
| `matching` | Which elements get the enhancement. Semantic roles where the role alone is enough, the attribute for the rest, and an opt-out |
| `spawnOn.events` | The events that can start the enhancement. A string means "the nearest match around the event's target". An object can say how to find the match (see `locate`) |
| `spawnOn.handOff` | The name of the instance method that receives the triggering event(s), once the instance has resolved |
| `spawnOn.preload` | Optional: `"idle"` imports the EMC's spawn module in `requestIdleCallback`, so the first interaction doesn't wait for the network. `false` (the default) loads on first event |

### 3. Page-level overrides

Each field can be overridden per call, and the whole thing stays JSON:

```json
[
    {
        "emc": "be-selective/emc.json",
        "matching": ".tm-tabs > [role=tablist]",
        "parse": true
    },
    {
        "emc": "be-bound/emc.json",
        "matching": "input[name]",
        "on": ["focusin", "input"]
    }
]
```

### 4. As an option to assignGingerly / assignFrom

Beside the existing `enhance` option, so it can sit in any config that already goes through assignFrom (an el-maker element's JSON, for instance):

```json
{
    "enhanceOn": [
        { "emc": "be-selective/emc.json" }
    ]
}
```

The root is the assignFrom target. The `signal` comes from the options, as `@eachTime` already requires.

### 5. In a page with no script of its own

This is optional and could come later. A declarative form, so a server-rendered page needs no module script of its own:

```html
<script type=module src="assign-gingerly/enhanceOnScripts.js"></script>
<script type=enhance-on>
    [{ "emc": "be-selective/emc.json" }]
</script>
```

## How it should behave

### Listening

1. Use one **capture-phase** listener per event type on the root, shared across all configs that use that type. Capture runs before any handler in the page, and works for events that don't bubble.
2. **Find the match** from `event.target` with `closest(matching)`. At the root, `event.target` is already retargeted into the root's own tree (a click inside a shadow root shows up at the document as its host). So the match is always in the root's scope, which keeps it in step with the root's `enhancementRegistry`. A shadow root that wants the behavior calls `enhanceOn` on itself.
3. **Already enhanced, or spawning:** do nothing new. If the instance has resolved, it has its own listeners and handles the event itself.

### `locate`: when the event happens outside the group

`beforematch` fires on the hidden panel, which sits outside the tablist, so `closest` finds nothing. The `byIdrefs` strategy follows ARIA relationships, which are semantic and generic:

1. Follow the origin's `aria-labelledby` ids, and check each element (and its `closest(matching)`).
2. Otherwise, find elements whose `aria-controls` names the origin's id, and check those the same way.

An escape hatch for cases JSON can't describe: `"locate": "static"` calls `SpawnClass.locate(origin, matching)`, after loading the module.

### Handing the event over

The instance's own listeners don't exist yet when the first event arrives. be-selective, for one, attaches them in `hydrate`, after an async `init`. So:

1. **Capture what will be gone later, at once.** After dispatch ends, `composedPath()` returns `[]` and `currentTarget` is null. Record `{event, origin: event.composedPath()[0], matched}` synchronously.
2. **Queue per element** until the instance resolves (`enh.whenResolved`). A fast double click while the module loads must not lose the second click.
3. **Hand over in order:** `instance[handOff](record)` for each queued record, then drop the queue. From then on, the instance's own listeners take over.
4. **Never re-dispatch.** A synthetic `click()` on a link navigates a second time, and a synthetic event has `isTrusted` false. The instance decides what the event means.
5. **keydown is a poor trigger.** Its default action happens before an async load can finish, so `preventDefault()` is too late. In practice focusin comes first anyway, so be-selective doesn't list keydown.

### Other rules

| Rule | |
|---|---|
| Cleanup | All listeners are removed when `signal` aborts. A `signal` is required, as for `@eachTime` |
| Permissions | The same `isAllowedImportPath` check as `enhanceAll` |
| Registration | The same `resolveAndRegister`, with gap 1 fixed |
| Attribute parsing | `parse` defaults to true here. Markup options should work, whatever started the enhancement |
| Mixing | If be-hive has already enhanced an element, `enhanceOn` sees it as enhanced and does nothing |
| Errors | A failed import or spawn is logged once per EMC, not once per event |

## Tests to write

1. A click inside a matching element spawns the enhancement once, and the instance receives that click through `handOff`.
2. Two clicks before the module resolves: both are handed over, in order.
3. A click after the instance resolves is not handed over (the instance's own listener has it).
4. An element added after `enhanceOn` was called is enhanced on its first click.
5. `closest` matching: a click on a child of the match counts, and a click outside every match does nothing.
6. Shadow DOM: `enhanceOn(document)` doesn't reach into a shadow root, and `enhanceOn(shadowRoot)` does, with the shadow root's registry.
7. `locate: byIdrefs`: a `beforematch` on a panel linked by `aria-labelledby` finds the group, and so does one linked by the tab's `aria-controls`.
8. `signal.abort()` removes every listener.
9. Opt-out: an element matching `:not([be-selective=off])` with `be-selective=off` is left alone.
10. Gap 1: a config with `customData` reaches the instance's `ctx.emc.customData`.
11. Gap 2: `parse: true` reads withAttrs options from the matched element.
12. `preload: "idle"` imports the module before any event, and spawns nothing until one comes.

## What changes on the enhancement side (be-selective)

These are notes for later, in the be-selective repo:

1. Add `matching` and `spawnOn` to emc.mjs (section 2).
2. Add the `takeSpawnEvent({event, origin, matched})` method. It runs the same choice as the matching listener would have: click, focusin, beforematch.
3. **The initial panel tab stop.** be-selective sets tabindex=0 on the shown panel at hydrate. With a lazy spawn, hydrate waits for the first interaction, so the page should render that tabindex itself. That fits "the page is correct before the script loads".

## Open questions

1. **Name.** `enhanceOn`, `enhanceOnEvent`, `spawnOn`? And `takeSpawnEvent` for the hand-off method?
2. **Where `matching` and `spawnOn` live.** In the enhancement's EMC as defaults (proposed), or only in the page's config?
3. **`locate` strategies.** Is `byIdrefs` (aria-labelledby, then aria-controls) enough to start with, plus the static escape hatch?
4. **The declarative script form** (section 5): now, later, or in be-hive instead?
5. **Gap 1 and gap 2:** fix them in `enhanceAll` first, as their own change, before building `enhanceOn`?

## Bruce's Feedback

> 1. **Name.** `enhanceOn`, `enhanceOnEvent`, `spawnOn`? And `takeSpawnEvent` for the hand-off method?

Sounds fine.

> 2. **Where `matching` and `spawnOn` live.** In the enhancement's EMC as defaults (proposed), or only in the page's config?

This is exactly where I was taken a bit by surprise.  I'm glad you are considering only in the page's config, if I understand what you are getting at.

The concern is that putting the events in enhConfig feels a little "hardcoded."  Perhaps in this case it is a safe thing to hardcode, because the functionality seems tightly coupled with clicking.  So my alternative, that somehow feels more natural to me:

```json
{
    "enhanceOn": [
        { 
            "event": "click", //or ["click", "mouseover"]
            "emc": "be-selective/emc.json" 
        }
    ]
}
```

I can see how it would be nice, if not specified in enhanceOn, to be able to default to whatever is specified in enhConfig, just to redundancy if every use case that makes sense will be "click."

I think the syntax I showed above should "override" any default settings.  If I were to choose only one path to implement though, I think it would be the alternative above rather than in enhConfig.  But I think we can support both, maybe?

> 3. **`locate` strategies.** Is `byIdrefs` (aria-labelledby, then aria-controls) enough to start with, plus the static escape hatch?

Yes, sounds good.

>  4. **The declarative script form** (section 5): now, later, or in be-hive instead?

Let's hold off on that for now, i.e. later.

> 5. **Gap 1 and gap 2:** fix them in `enhanceAll` first, as their own change, before building `enhanceOn`?

Sounds good.

Please either engage in another round of clarifications, or add your implementation notes below.

## Claude's Implementation Notes I: gaps 1 and 2 in `enhanceAll`

**Status:** gap 1 is fixed in [enhanceAll.ts](../../../enhanceAll.ts). Gap 2 turned out not to be a gap. `enhanceOn` isn't built yet; see "Before building `enhanceOn`" below.

### Gap 1: fixed

`resolveAndRegister` now registers the whole `enhConfig`, with `spawn` replaced by the resolved class and the EMC's `customData` added:

```ts
const registryItem: any = { ...enhConfig, spawn: SpawnClass };
if (customData !== undefined) registryItem.customData = customData;
```

be-selective reads `(ctx.emc || ctx.config).customData`, so it now finds `customData` on `ctx.config`, the same as after `defBeSelective`. Other `enhConfig` fields (`allowUnprefixed`, `matching`, and later `spawnOn`) come along too.

An `enhKey` that is already registered (by be-hive, or by be-selective's `def.js`) is still used as is, without change. So be-selective's `def.js` workaround still matters for its own path, but `enhanceAll` no longer depends on it.

### Gap 2: not a gap

`enh.get` already parses `withAttrs` for any registry item that has it ([object-extension.ts](../../../object-extension.ts), `get`), and `enhanceAll` already copied `withAttrs`. So `be-selective-follows-focus` was read all along. On a built-in element like `<div role=tablist>`, unprefixed attributes are read, as well as `enh-` ones.

Why it looked broken: gap 1 stopped the instance from ever hydrating, so `followsFocus` had no effect, even though it was in `initVals`.

So the `parse` option was never read, and it still isn't. I changed its doc comment in `EnhanceConfig` and its row in the README table to say so. I'd leave it that way. A working `parse: false` would need a second registry item per EMC, and no one has asked for that.

### Tests

New: [tests/enhance-all.html](../../../tests/enhance-all.html) and `enhance-all.spec.ts`, with a small fixture EMC and spawn class in `tests/enhance-all-fixtures/`:

1. It spawns on elements matching the EMC's `matching`, and only those.
2. Gap 1: `customData` reaches `ctx.config.customData`.
3. Gap 1: the registry item keeps the rest of `enhConfig` (`enhKey`, `matching`), with `spawn` resolved to a class.
4. Gap 2: `be-fixture-follows-focus` in the markup gives `initVals.followsFocus === true`.
5. Without the attribute it's `false`: the `Boolean` parser gives `false`, not `undefined`.

**Verification:** I ran the page in Playwright's Chromium (160), against a scratch build of the `.ts`: 5/5 pass. With the old registry-item code put back (scratch only), tests 2 and 3 fail and 4 and 5 still pass, which confirms both findings. I didn't run the full Playwright suite.

Where `Element.prototype.customElementRegistry` doesn't exist, the page records one "skipped" pass instead of failing. `enh.get` needs it, so `enhanceAll`, and later `enhanceOn`, can't spawn anything in those browsers.

**Note:** `enhanceAll.js` in the repo was rebuilt from the `.ts` while I worked, probably by a watch build. I didn't edit it.

### README

In the `enhance` option section:

- The `parse` row now says it isn't used, and that attributes are always parsed when the EMC has `withAttrs`.
- A new note says what the registry item contains, and that an existing registration is used as is.

## Before building `enhanceOn`: what I took from your feedback

**Names:** `enhanceOn`, and `takeSpawnEvent` for the hand-off method.

**Events: the page config can say them, and the EMC can give defaults.** Both are supported, and the page wins:

```json
{
    "enhanceOn": [
        { "event": "click", "emc": "be-selective/emc.json" },
        { "event": ["click", "focusin"], "emc": "be-selective/emc.json" }
    ]
}
```

The resolution order for events is:

1. the page config's `event` (a string or an array);
2. otherwise the EMC's `enhConfig.spawnOn.events`;
3. otherwise an error, logged once.

I'll use your `event` key in place of the `on` I used in section 3. An item in the array can also be an object, to give `locate`: `{ "type": "beforematch", "locate": "byIdrefs" }`. The same goes for `matching`, `handOff` and `preload`: the page's value if given, else the EMC's.

**`locate`:** `byIdrefs`, plus `"static"` as the escape hatch.

**Declarative script form:** later.

### Three small questions before I build it

1. **No events anywhere.** When neither the page nor the EMC names any events: log an error and skip that entry (my preference), or default to `"click"`?
2. **`handOff` with no such method.** If the instance has no `takeSpawnEvent` (or whatever `handOff` names), should the queued events be dropped quietly? My preference is to drop them, with a one-time `console.warn` per EMC. An enhancement that only needs spawning, and not the event itself, can then leave `handOff` out entirely, and no warning is logged.
3. **The `enhanceOn` option in assignFrom needs a `signal`**, as `@eachTime` does. If it's missing: throw (like `@eachTime`), or listen for the life of the page?

## Bruce's Response I

I agree with your recommendations for 1 and 2

For 3, I'm leaning towards listen for the life of the page.

## Claude's Implementation Notes II: `enhanceOn`

**Status:** implemented in the `.ts` sources, with your answers: no events → log an error and skip; no hand-off method → drop, warning once per EMC; no `signal` → listen for the life of the page. Your watch build has already compiled the `.js`. Nothing is committed.

### Files

- **[enhanceOn.ts](../../../enhanceOn.ts)** (new): `enhanceOn(root, configs, { signal, permissionProcessor })`. It resolves once the EMCs are loaded and the listeners attached. It rejects on a disallowed EMC path or an EMC with no `enhConfig`, as `enhanceAll` does. Added to `exports` in package.json.
- **[enhanceAll.ts](../../../enhanceAll.ts):** the EMC loading (with the path check) is now an exported `loadEMC`, and `resolveAndRegister` is exported, so both functions share them. `enhanceAll` behaves the same, with the same error messages.
- **The `enhanceOn` option** in assignGingerly, assignFrom and assignFromAsync, next to `enhance`. The root is the target, when it's an element, a document or a shadow root (`utils/isEventRoot.ts`). The `signal` comes from the options.
  - **assignFrom** tracks the setup, so `whenSettled(target)` waits until the listeners are attached.
  - **assignFromAsync** awaits it.
  - **assignGingerly** fires and forgets.
- **Types** in `types/assign-gingerly/types.d.ts`: `EnhanceOnConfig`, `EnhanceOnOptions`, `SpawnOnConfig` (the EMC's `spawnOn`), `SpawnOnEvent` and `SpawnEventRecord` (what `takeSpawnEvent` receives). `enhanceOn` is also on both options interfaces. **Note:** `types` is a git submodule, so this change has to be committed there as well.

### How it behaves

- **Config:**
  - **Events:** the page's `event` wins, else `enhConfig.spawnOn.events`. It can be a string, a `{ type, locate }` object, or an array of either; the last entry per type wins.
  - **`matching`, `handOff`, `preload`:** the page's value wins over the EMC's in the same way. `matching` falls back to `'*'`, as in `enhanceAll`.
- **Listeners:** one capture listener per event type per call, shared by that call's configs. Two separate calls on the same root each have their own listeners; I didn't share them across calls.
- **Finding the match:** from `event.target` as seen at the root, and never outside the root (an element root has ancestors, so `closest` is checked against `root.contains`).
- **`byIdrefs`:** tries `closest` first, then `aria-labelledby`, then `[aria-controls~=id]`, checking each candidate with `matches`, then `closest`.
- **`static`:** calls `SpawnClass.locate(target, matching, root)` after loading the module.
- **Per element:**
  1. The first event queues a record `{ event, origin: composedPath()[0], matched }` and starts the spawn.
  2. Later events join the queue.
  3. After the spawn, `enhanceOn` waits for `enh.whenResolved` **only if** the registry item has `lifecycleKeys.resolved`. Otherwise it hands over right after spawning.
  4. It then calls `instance[handOff](record)` for each record in order and marks the element done. Later events are left to the instance's own listeners.
- **Skipped cases:**
  - An element already enhanced under the same `enhKey` (be-hive, say) is marked done without a hand-off.
  - `canSpawn` returning false marks the element done.
  - A failed import, spawn or hand-off is logged once per EMC.
- **`preload: 'idle'`:** loads and registers the module in `requestIdleCallback`, unless `signal` has already aborted.

### Tests

[tests/enhance-on.html](../../../tests/enhance-on.html), `enhance-on.spec.ts` and `tests/enhance-on-fixtures/`: 20 tests, covering all 12 from "Tests to write" plus:

- `withAttrs` and `customData` reaching the instance;
- matching by attribute as well as by role;
- the page's `event` overriding the EMC's;
- the hand-off warning;
- `locate: "static"`;
- the no-events error;
- the assignGingerly and assignFrom options.

**Verification:** I haven't run the Playwright suite. I loaded the pages in Playwright's Chromium (160), against your watch-built `.js`:

- `enhance-on`: 20/20 pass.
- `enhance-all`: 5/5 pass.
- `ternary-command`: 107/107 pass.
- Against a scratch build, `basic`, `assign-features` and `assign-features-advanced` pass too.
- **Tests can fail:** I broke two things in a scratch copy (no `signal` on the listeners, and only the first queued event handed over), and the abort test and the two-clicks test each failed.
- **Already failing:** `itemscope-managers` throws "Element must have itemscope attribute…" on load. It does the same without these changes.

### README

A new section, "Enhancing on first interaction with `enhanceOn`", after the `enhance` section: the standalone call, the option, the config table with the EMC defaults, `locate`, the hand-off, and the notes.

### For be-selective

1. Add `matching` and `spawnOn` to emc.mjs. Also add **`lifecycleKeys: { "resolved": "resolved" }`**: without it, `takeSpawnEvent` is called right after the constructor, before the async `init` and `hydrate`. be-selective already propagates `resolved`, so `whenResolved` should work once the key is declared. I haven't checked that roundabout dispatches a `resolved` event on the instance.
2. Add `takeSpawnEvent({ event, origin, matched })`.
3. Render the shown panel's initial `tabindex=0` in the page.
