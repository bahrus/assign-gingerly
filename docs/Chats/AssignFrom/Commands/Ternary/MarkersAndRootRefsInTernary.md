# `!` markers and `$0` in ` ?=` ternaries

From tree-mui's [Chats/Button.md](../../../../../../../custom-elements/tree-mui/Chats/Button.md), gap 1 of "Claude's Implementation Notes I".

---

## Bruce's Ask

(From tree-mui's Button chat.)

> 1. **assign-gingerly: a ` ?=` condition ignores the `!` and `!!` markers.**
>
> Can you please create a chat item for this?

## Claude's Proposal

**Status:** proposal only. Nothing in the repo has been changed.

### The problem

Everywhere else in `assignFrom`, an RHS string is resolved by `resolveStringValue` ([resolve/getValues.ts](../../../../../resolve/getValues.ts)). That function handles:

- `?.` paths;
- root references: `$0`, `$root`, `$parent`;
- protocols;
- the `!` / `!!` markers in front of any of those.

The ` ?=` operator resolves its elements with its own `resolveTernaryValue` ([assignFrom.ts](../../../../../assignFrom.ts)). That only knows `?.` paths, `$root` / `$parent`, and protocols. Anything else is passed through as a literal string, which is truthy.

Measured with assign-gingerly 0.0.114:

| Pattern | Source | Expected | Got |
|---|---|---|---|
| `'?.n ?=': ['!?.href', 'a']` | `href: 'x'` | skipped | `'a'` (the guard always passes) |
| `'?.n ?=': ['?.flag', '!?.flag', 'x']` | `flag: true` | `false` | `'!?.flag'` |
| `'?.n ?=': ['?.flag', ['!?.flag', 't', 'e'], 'x']` (nested) | `flag: true` | `'e'` | the whole inner array |
| `'?.n ?=': ['$0?.flag', 'then', 'else']` | target `flag: false` | `'else'` | `'then'` |
| `'?.n ?=': ['?.x', '$0?.flag', 'else']` | target `flag: 'T'` | `'T'` | `'$0?.flag'` |

It fails silently: a condition that reads as "not href" is always true. In tree-mui's `tm-button`, `'?.buttonEl?.append ?=': ['!?.href', '?.contentEl']` moved a link's content straight back into the `<button>`, so links rendered empty. I worked around it with a derived boolean (`'?.isLink': '!!?.href'`, which works, since it's a plain value) and an equality guard (`[['?.isLink', false], …]`).

### The proposed change

1. **`resolveTernaryValue` delegates strings to the same resolution as other values.** Export something like `resolveRHSString(value, source, options)` from getValues.ts, a thin wrapper around `resolveStringValue`. Then `!` markers, `$0`, `$root`, `$parent` and protocols behave the same in every position: condition, results, and both sides of a comparison.
2. **Nested-ternary detection uses `isReferenceString`.** The check "first element starts with `?.` or is a `$root` / `$parent` reference" becomes `isReferenceString(first, protocols)`, which already accepts `!`-prefixed and `$0` references. A literal array like `['!important', 'x']` stays a literal, as now: `isReferenceString` only accepts `!` in front of a real reference.
3. **The chain markers aren't affected.** `'||'` and `'??'` are exact-match strings, checked before resolution.

### Compatibility

The only patterns whose behavior changes are those above, which currently give results nobody would want: a literal `'!?.x'` or `'$0?.x'` string assigned, or a guard that always passes. A literal string that starts with `!` but isn't followed by a reference (`'!important'`) still passes through unchanged.

### Tests

Add these to `tests/ternary-command.spec.ts`: the five rows above, plus `'!important'` staying literal in a result position, and `'!!?.x'` as one side of a comparison guard (`[['!!?.x', true], 'y']`).

### Docs

In ternary-assignment.md, add one line under "Syntax": each element can be anything an `assignFrom` RHS can be, including `!` / `!!` markers and `$0`, with a guard example: `'?.hidden ?=': ['!?.items?.length', true]`.

### After it's in (tree-mui)

`button/el-maker.mjs` can drop the `isLink` merge and use `'!?.href'` directly, as first written.

## Bruce's Response I

Can you please provide an example of what this looks like?


## Claude's Response I

### A small example

```js
const target = {};
const source = { href: '' };

assignFrom(target, {
    '?.label ?=': ['!?.href', 'button', 'link'],
}, source);
```

The source has no `href`, so the intended reading is "not href → `'button'`".

- **Today:** the condition `'!?.href'` isn't recognized as a reference. It's passed through as the literal string `'!?.href'`, which is truthy, so `target.label` is always `'button'`, even when `source.href` is `'https://…'`.
- **After the change:** `'!?.href'` is resolved the way any other RHS is: read `source.href`, then negate. With `href: ''` → `'button'`; with `href: 'https://…'` → `'link'`.

The same goes for result positions and `$0` (the target):

```js
const target = { flag: false };
const source = { flag: true };

assignFrom(target, {
    '?.a ?=': ['?.flag', '!?.flag', 'x'],      // today: 'x' is skipped, a = '!?.flag' (the string)
                                               // after:  a = false
    '?.b ?=': ['$0?.flag', 'then', 'else'],    // today: b = 'then' ('$0?.flag' is a truthy string)
                                               // after:  b = 'else' (target.flag is false)
}, source);
```

### The real case: tree-mui's `tm-button`

What I first wrote, which looks right but never moves content into the link:

```js
{
    ifAllOf: [props.contentEl],
    assign: {
        '?.linkEl?.append ?=': ['?.href', '?.contentEl'],
        '?.buttonEl?.append ?=': ['!?.href', '?.contentEl'],   // guard always passes today
    }
}
```

Because the second guard always passes, the content is appended to the `<a>` and then moved straight back into the `<button>`, so links render empty.

What `button/el-maker.mjs` has to do today, with a derived boolean and equality guards:

```js
{
    ifKeyIn: [props.href],
    assign: {
        '?.isLink': '!!?.href',            // works: a plain RHS takes the marker
    }
},
{
    ifKeyIn: [props.isLink],
    ifAllOf: [props.contentEl],
    assign: {
        '?.linkEl?.append ?=': [['?.isLink', true], '?.contentEl'],
        '?.buttonEl?.append ?=': [['?.isLink', false], '?.contentEl'],
    }
},
```

After the change, the first version works as written. The `isLink` prop, its `ifKeyIn` block, and the equality guards can all go:

```js
{
    ifKeyIn: [props.href],
    ifAllOf: [props.contentEl],
    assign: {
        '?.linkEl?.append ?=': ['?.href', '?.contentEl'],
        '?.buttonEl?.append ?=': ['!?.href', '?.contentEl'],
    }
},
```

### What doesn't change

```js
'?.cls ?=': ['?.urgent', '!important', 'normal']
```

`'!important'` isn't `!` followed by a reference, so it stays the literal string `'!important'`, as now.

## Bruce's Response II

Please implement this change and add implementation notes below.


## Claude's Implementation Notes I

**Status:** implemented in the `.ts` sources. The `.js` files have **not** been regenerated (per CLAUDE.md). `tsc --noEmit` is clean.

### The change

1. **[resolve/getValues.ts](../../../../../resolve/getValues.ts):** a new export, `resolveRHSString(value, source, options)`. It returns literals unchanged right away (`isReferenceString` is false). Otherwise it sets up aliases and substitutions and calls the existing private `resolveStringValue`, which is the same code `getValues` uses for every string RHS.
2. **[assignFrom.ts](../../../../../assignFrom.ts), `resolveTernaryValue`:** now one line. Strings go to `resolveRHSString`; anything else passes through. It still covers every position: condition, results, chain candidates, and both sides of a comparison.
3. **`isNestedTernary`:** the trigger is now `isReferenceString(first, options.protocols)` instead of "starts with `?.` or is `$root` / `$parent`". It takes `options` for the protocols.
4. **Unused import:** `isFromStackReference` is no longer used in assignFrom.ts, so I removed it.

`assignFromAsync` hands ` ?=` keys to `assignFrom`, so it gets the fix too.

### Something the proposal missed: protocols were broken too

The old `resolveTernaryValue` passed a protocol string to `getValue`, which only handles `?.` paths and root references, so it returned the string unchanged. A protocol in a ` ?=` condition was therefore always truthy, and one in a result was assigned as the literal `'p://k'`. Both now resolve through the protocol handler. (A protocol inside `{ join: [...] }` already worked, because that goes through `getValues`.)

### Behavior changes

- The five patterns in the proposal's table now give the expected results.
- Protocols resolve in ternary positions (above).
- An array in a result position whose first element is a protocol string or a `!`-marked reference is now a nested ternary, not a literal array. `['!important', 'x']` is still a literal.
- **Not guarded:** if an async protocol returns a Promise in a condition or result (outside `join`), the Promise is used as is: truthy as a condition, assigned as a result. Before, the literal string was used instead, so this was never right. A `join` still throws on a thenable. If you'd like, the same `assertNoThenable` check can be added to `resolveTernaryValue`.

### Tests

These are added to [tests/ternary-command.html](../../../../../tests/ternary-command.html), which `ternary-command.spec.ts` loads:

- `!?.href` guard: skipped when `href` is truthy, assigned when it's falsy.
- `!?.flag` in a result → `false`.
- A nested ternary starting with `!?.flag`.
- `$0?.flag` as the condition, and as a result.
- `'!important'` stays a literal, both as a result and as the first element of a literal array.
- `[['!!?.x', true], 'y']`: assigned when `x` is truthy, skipped when it isn't.
- A `!?.b` chain candidate.
- A protocol in the condition and in a result.

**Verification:** I haven't run Playwright. I compiled the `.ts` to a scratch folder and ran the same 14 cases in Node: all pass. Against the repo's current `.js`, 8 of the 14 fail, which confirms the bug.

### Docs

[docs/ternary-assignment.md](../../../../../docs/ternary-assignment.md):

- **Syntax:** each element can be anything an `assignFrom` RHS string can be, including `$0` and `!` / `!!` markers. Adds the `['!?.items?.length', true]` example and the `'!important'` note.
- **Nested ternaries:** the trigger is now described as "a reference string", and the two bullets about it are updated (protocols now trigger nesting).
- **Notes:** the resolution bullet now lists `$0` / `$root` / `$parent` and the markers, for condition, result and comparison values.

### Not done (tree-mui)

`button/el-maker.mjs` still has the `isLink` workaround. Once this is built and published, it can switch to the `'!?.href'` version shown in Claude's Response I.
