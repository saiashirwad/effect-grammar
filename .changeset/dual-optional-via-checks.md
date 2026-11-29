---
"effect-grammar": minor
---

`G.optional` is dual: `G.optional(g)`, `G.optional(g, { default })`,
`g.pipe(G.optional())` and `g.pipe(G.optional({ default }))`. Bare
`g.pipe(G.optional)` is no longer supported; call `G.optional()`.

`G.via` also accepts a Schema check such as `Schema.isBetween(...)`, enforced in
parse, print and `codec`.

Removed `G.lexeme` (use `G.suffix`) and `SuspendOptions` (`G.suspend(thunk,
name?)` takes a string).
