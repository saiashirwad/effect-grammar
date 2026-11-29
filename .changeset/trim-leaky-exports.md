---
"effect-grammar": minor
---

Trim leaky and micro exports.

- **Breaking:** `SuspendOptions.syntax` is removed. A gen that omits a `suspend`
  step is checked when the thunk resolves, so recursive grammars with no value
  just use `G.suspend(() => g)`.
- **Breaking:** `describe` is no longer exported.
- **Breaking:** `space`, `spaces`, `trivia` and `symbol` are removed. Use
  `G.whitespace(pattern = /\s*/, print = "")`, for example `G.whitespace(/\s+/,
  " ")` for required whitespace. `G.lexeme(grammar, trivia)` now takes its
  trivia explicitly and is dual.
- **Breaking:** `defaulted` is removed. Use `G.optional(inner, { default })`,
  which returns a `Grammar<A>`.
- `G.seq` accepts strings as well as `Grammar<void>` parts.
- **Breaking:** `ParseError.found` is a byte value (number) for binary input and
  a string for text.
