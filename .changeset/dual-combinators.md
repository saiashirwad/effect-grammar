---
"effect-grammar": minor
---

Make grammar combinators `dual`. Every combinator that takes a grammar also
accepts it first: `G.many(item, { min: 1 })`, `G.sepBy(item, ",")`,
`G.repeat(item, 3)`, `G.as(item, value)`, `G.between(item, open, close)`,
`G.prefix`, `G.suffix`, `G.label`, `G.skip`, `G.defaulted`, `G.via`,
`G.transform`, `G.filter` and `G.countPrefixed`. The existing `pipe` forms keep
working.

Write callbacks data-first, as in `G.filter(G.integer, (n) => n > 0,
"positive")`: the callback parameter is inferred from the grammar without
annotation. In a `pipe` it still needs one.
