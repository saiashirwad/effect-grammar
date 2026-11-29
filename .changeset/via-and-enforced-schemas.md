---
"effect-grammar": minor
---

Validate with one Schema on every path. This release contains breaking changes.

- Add `G.via(schema)`, which runs a `Schema.Codec<B, A>` over a grammar of `A`.
  Parsing decodes, printing encodes, and `codec` derives from the schema. A
  refinement such as `Schema.Int.check(Schema.isBetween(...))` now rejects in
  `parse`, `print`, and `codec`.
- `G.transform` requires `to`. Parsing validates the decoded value against it,
  and printing validates the input before `encode`. `codec` no longer throws for
  a transform without an output schema.
- Remove `G.transformOrFail` and `TransformOrFailOptions`. Use `G.via` with a
  schema built from `SchemaTransformation.transformOrFail`.
- `codec` includes `G.filter` predicates as schema checks, so a constraint needs
  no matching `to`.
- Remove `Binary.bitSchema`, `uintSchema`, `intSchema`, `uint64Schema`, and
  `int64Schema`. Binary primitives state each range once, and their errors now
  carry the schema's message, such as `expected a value between 0 and 255`.
- Parse and print errors from `G.integer` read `an integer`.
