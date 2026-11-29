---
"effect-grammar": minor
---

Unify `choice` with tag dispatch, print fast by default, and add a `verify`
option.

- **Breaking:** `dispatch` and `taggedChoice` are removed. `G.choice([a, b])`
  detects a field that every branch fixes to a distinct constant (a `gen`
  return, `struct` field, or `as`) and prints by it in O(1). `{ by: "kind" }`
  names the field for branches behind `suspend` or `transform`, and throws if a
  branch's tag cannot be read.
- **Breaking:** the default print policy is "first branch that prints, no
  re-parse". The `print` option is removed; `{ backtrack: "roundTrip" }` keeps
  the per-branch re-parse for overlapping branches. `print` still verifies the
  whole value, so a value printed through the wrong branch is rejected.
- **Breaking:** `G.match(ref, { key: grammar })` takes an object map for string
  or number keys. The entries-array form and boolean keys are removed, and a
  numeric ref matches the object key's text.
- **Breaking:** `printUnchecked` is removed. Use `print(grammar, value, {
  verify: false })`; `codec(grammar, { verify: false })` skips verification when
  encoding.
