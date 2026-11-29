---
"effect-grammar": minor
---

Make a grammar's domain a runtime property. This release contains breaking
changes.

- Grammar nodes record whether their terminals are text, bytes, or neutral.
  Combining text and byte terminals throws at construction.
- Root `parse`, `print`, `printUnchecked`, and `codec` follow the grammar's
  domain. `G.parse(bytesGrammar, bytes)` and `G.print(bytesGrammar, value)` use
  `Uint8Array`, and `G.codec` encodes to `string` or `Uint8Array`. A neutral
  grammar parses from the input's runtime type and prints text.
- `G.lengthPrefixed` is polymorphic: it takes characters in text and bytes in
  binary.
- `effect-grammar/Binary` no longer exports `parse`, `print`, `printUnchecked`,
  `codec`, `lengthPrefixed`, or the `Grammar` alias. Use the root versions and
  `G.Grammar<A, "bytes">`.
- `effect-grammar/testing` helpers accept text and bytes grammars, and
  `Testing.Binary` is removed.
- The `effect-grammar/Text` and `effect-grammar/Schema` entry points are
  removed. `codec` and `CodecOptions` come from the root.
- The root no longer exports the `NeutralGrammar` and `DomainOf` types. Use
  `Grammar<A, never>` for a neutral grammar.
