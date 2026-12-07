# Finding `onAssigned` through the prototype chain

Item 3 of "Remaining items" (gap 3) in tree-mui's [Chats/TextField.md](../../../../../../custom-elements/tree-mui/Chats/TextField.md#remaining-items-worth-fixing-before-the-next-component).

---

## Bruce's Ask

(From tree-mui's TextField chat.)

> 3. **assign-gingerly: find `onAssigned` through the prototype chain** (gap 3).
>
> Please create a chat item in assign-gingerly.

## Claude's Proposal

**Status:** proposal only. Nothing in the repo has been changed.

### The problem

`assignFeatures` calls a spawn class's `static onAssigned` only if the class defines it **itself** ([assignFeatures.js](../../../../assignFeatures.js), step 7):

```js
if (resolvedSpawn && !isAsyncSpawn(resolvedSpawn) &&
    Object.hasOwn(resolvedSpawn, 'onAssigned') &&
    typeof resolvedSpawn.onAssigned === 'function') {
    await resolvedSpawn.onAssigned(ctr, featureConfig, key);
}
```

A subclass of a catalog feature, penciled in with `spawn`, inherits `onAssigned` but doesn't own it, so **the base class's class-level setup is silently skipped.**

**What it broke in tree-mui:**

- **A FaceUp subclass:** `FaceUp.onAssigned` sets `formAssociated = true` on the element class. Without it, every form API threw ("not a form-associated custom element"), with no hint that the subclass was the cause.
- **A RoundaboutFeature subclass:** `RoundaboutFeature.onAssigned` runs `makeRoundaboutReady`, which installs the getters and setters and loads the processors. Without it, roundabout falls back to its slower path.

The workaround is to redeclare it in every subclass:

```js
static async onAssigned(ctr, featureConfig, key) {
    await super.onAssigned(ctr, featureConfig, key);
}
```

tree-mui's `shared/SyncRoundabout.js` still has it. el-maker's NewCustomElement.md suggests subclassing catalog features ("penciling in"), so every author who does that will hit this.

### The proposal

Look `onAssigned` up the normal way, which includes inherited statics:

```js
if (resolvedSpawn && !isAsyncSpawn(resolvedSpawn) &&
    typeof resolvedSpawn.onAssigned === 'function') {
    await resolvedSpawn.onAssigned(ctr, featureConfig, key);
}
```

Inside an inherited `onAssigned`, `this` is the subclass, so code that uses `this` (FaceUp passes `FaceUp` to `integrateWithRoundabout` by name, not `this`) keeps working.

Update the README line "checks if the spawn class defines `static onAssigned` (via `Object.hasOwn`)" to match.

### Why `Object.hasOwn` might be there

I don't know the original reason. It went in with 0.0.73. Two possibilities worth checking before changing it:

1. **A spawn class that extends something with an unrelated `static onAssigned`.** The itemscope / enhancement managers have their own `static onAssigned(instance, value, ctx)`, with a different signature (README, "With `static onAssigned`"). A class that extends one of those and is also used as a feature spawn would have the wrong one called. That seems unlikely, and the same class would have the same problem if it declared its own.
2. **Calling it twice.** If a base class and a subclass were both registered as features on the same element, each would call the base `onAssigned` once. But that's what the redeclaration workaround does today too, and each call has its own `key` and `featureConfig`, so it's correct.

If (1) matters, a narrower option is to walk the chain and stop at classes that aren't feature spawns, but I'd start with the plain lookup.

### Suggested tests

- A subclass of a spawn class with an async `onAssigned`, without redeclaring it: `onAssigned` is called once, with `this` the subclass and the right `ctr`, `featureConfig` and `key`.
- A subclass that does redeclare it and calls `super`: called once each, as now.
- Sequential ordering still holds when the `onAssigned` is inherited: a later feature sees what an earlier one suggested.
- A class with no `onAssigned` anywhere: `assignFeatures` still runs synchronously and returns `undefined`.

### What it removes

- The redeclaration in tree-mui's `SyncRoundabout.js` (which goes away entirely if [roundabout's SyncInitialValues.md](../../../../../../roundabout/Chats/SyncInitialValues.md) is done).
- The pitfall for authors subclassing catalog features. NewCustomElement.md could then drop any warning about it.

### Questions

1. Is there a reason for `Object.hasOwn` that I've missed?
2. Plain lookup, as proposed, or walk the chain with a stop condition?

## Bruce's Response I

> 1. Is there a reason for `Object.hasOwn` that I've missed?

No, probably just not encountered the need so far.

>  2. Plain lookup, as proposed, or walk the chain with a stop condition?

Plain lookup.

Please provide implementation notes below.

## Claude's Implementation Notes

**Status:** implemented in the `.ts` source. `assignFeatures.js` has **not** been regenerated (per CLAUDE.md), so the build needs to run before the new tests will pass.

### The change

[assignFeatures.ts](../../../../assignFeatures.ts), step 7 of `installOneFeature`: dropped the `Object.hasOwn(resolvedSpawn, 'onAssigned')` check. The condition is now:

```ts
if (resolvedSpawn && !isAsyncSpawn(resolvedSpawn) &&
    typeof (resolvedSpawn as any).onAssigned === 'function') {
    await (resolvedSpawn as any).onAssigned(ctr, featureConfig, key);
}
```

Plain lookup, as agreed. The call is still made on `resolvedSpawn`, so an inherited `onAssigned` runs with `this` set to the subclass.

### README

In "Class-level setup with `static onAssigned`" → "How it works", the `Object.hasOwn` bullet now says the hook can be the class's own or inherited, that subclasses don't need to redeclare it, and that `this` is the subclass.

### Tests

Added an "onAssigned — found through the prototype chain" section to [tests/assign-features-advanced.html](../../../../tests/assign-features-advanced.html) (run by the existing `assign-features-advanced.spec.ts`):

1. **Inherited async `onAssigned`**: called once, `this === SubFeature`, with the right `ctr`, `featureConfig` (same object) and `key`.
2. **Redeclared with `super`**: the subclass and base each run once, in order, and the base sees `this.name === 'SubFeature'`.
3. **Sequential ordering when inherited**: an inherited async hook on feature `a` (with a 10 ms delay) finishes before an inherited sync hook on feature `b` runs, and `b` sees what `a` set on `ctr`.
4. **No `onAssigned` anywhere**: `assignFeatures` resolves to `undefined` and the feature getter still returns a `SubFeature` instance.

### Something I noticed

The README still says "If no features have `onAssigned`, `assignFeatures` runs synchronously and returns `undefined`", but `assignFeatures` is now an `async function` and always returns a Promise. So test 4 checks the resolved value, not that it ran synchronously. I left that README bullet alone because it isn't part of this item, but it's out of date.

### Follow-ups (other repos, not done here)

- tree-mui `shared/SyncRoundabout.js`: the `static async onAssigned(...) { await super.onAssigned(...) }` redeclaration can be removed once this version is published and picked up.
- el-maker NewCustomElement.md: no warning about redeclaring `onAssigned` is needed for penciled-in subclasses.

## Bruce's Response II

> The README still says "If no features have `onAssigned`, `assignFeatures` runs synchronously and returns `undefined`", but `assignFeatures` is now an `async function` and always returns a Promise. So test 4 checks the resolved value, not that it ran synchronously. I left that README bullet alone because it isn't part of this item, but it's out of date.

Can you make sure the README.md is accurate?

## Claude's Implementation Notes II

**Status:** README updated. One type-only change in [assignFeatures.ts](../../../../assignFeatures.ts). `.js` not regenerated.

### What was wrong

Besides the "runs synchronously and returns `undefined`" bullet, the stale part was bigger: `assignFeatures` awaits `resolveAndCacheSpawns` **before** installing any getters, even when every spawn is a plain class. So the getters aren't on the prototype until at least one microtask later. Every README example that called `customElements.assignFeatures(...)` without `await`, then `define`d and used an element on the next lines, would get `undefined` for the feature.

### README changes

- **All examples:** `await` added to every `customElements.assignFeatures(...)` call.
- **API reference:** the return type is now `Promise<void>` (was `Promise<void> | undefined`), commented "await it before define()".
- **How it works, step 3:** says the getters are installed only after the spawns are resolved, with a link to the new section.
- **Error conditions:** the first four cases now *reject* the Promise; the last two still throw from the getter on first access. The `PropertyBag` example comment changed from `// Error!` to `// Rejects!`.
- **Important ordering:** now "Call and `await` `assignFeatures` before `customElements.define()`."
- **Async spawn intro:** no longer says it returns a Promise only when a spawn is async.
- **`onAssigned` section:**
  - The usage comment is now "Resolves once every onAssigned (sync or async) has completed".
  - The "runs synchronously and returns `undefined`" bullet is removed.
  - The "Async spawners can't define `onAssigned`" bullet was also wrong: the class cache holds the *resolved* class, so `onAssigned` runs on lazily loaded spawns too. It's replaced with a bullet saying so.
- **"`await` is always safe" → "Always `await` `assignFeatures`":** explains that it always returns a Promise and that errors reject. It shows the wrong form (no `await`, the feature is `undefined`) next to the right one.

### Code

The `CustomElementRegistry.prototype.assignFeatures` wrapper was typed `Promise<void> | undefined`. It's now `Promise<void>`, matching the `declare global` interface and what it actually returns.

### Not checked

Of the other docs, only `docs/withAttrs.md` had an un-awaited call, and it now has `await` too (not counting `docs/Chats`). Other repos may still call `assignFeatures` without `await`.
