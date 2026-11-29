# effect-grammar

Describe a text or binary format once, then parse and print it with the same
grammar.

```sh
npm install effect@rc effect-grammar
```

Requires `effect` version `>=4.0.0-rc.112 <5` and Node 20 or later.

## Why this exists

`effect-grammar` derives parsing and printing from the same grammar. You do not
have to keep two descriptions of a format in sync.

User transformations and ambiguous alternatives can still break round trips. By
default, printing verifies its output by parsing it back. It fails if the result
is not an equal value.

Use the grammar directly, or pair it with an Effect `Schema` to validate values.

## Quick start

Parse and print an endpoint like `https://host:port`. Define the grammar, then
derive an Effect `Schema` codec from it.

```ts
import { Schema } from "effect"
import * as G from "effect-grammar"

const endpoint = G.gen(function*() {
  yield* G.literal("https://")
  const host = yield* G.regex(/[^:/?#]+/, "host")
  yield* G.literal(":")
  const port = yield* G.integer
  return { host, port }
})

const Endpoint = G.codec(endpoint)
// Schema.Codec<{ host: string; port: number }, string>

Schema.decodeSync(Endpoint)("https://effect.website:443")
// { host: "effect.website", port: 443 }

Schema.encodeSync(Endpoint)({ host: "effect.website", port: 443 })
// "https://effect.website:443"

Schema.encodeSync(Endpoint)({ host: "effect.website", port: 4.5 })
// throws: Expected an integer at ["port"]
```

The grammar specifies the syntax. The codec derives the value schema from it.

Schema synchronous APIs throw on invalid input. See
[Schema codecs](#schema-codecs) for details on derived checks and custom target
schemas.

You can run the grammar directly without a Schema. `G.parse` and `G.print`
return synchronous Effect `Result`s with a success or failure. Parsing requires
the whole input to match:

```ts
G.parse(endpoint, "https://effect.website")
// Failure: line 1, column 23: expected ":", found end of input

G.print(endpoint, { host: "a:b", port: 1 })
// Failure: .host: expected /[^:/?#]+/, got "a:b"
```

Constructing an invalid grammar definition can throw.

## How `gen` works

The `G.gen` block runs **once** when the grammar is constructed, not on every
parse.

Each `yield*` records a step in order. Steps that produce data, like
`G.integer`, yield a `Ref`, a placeholder for a future value. Syntax-only steps,
like `G.literal`, have a yield type of `void`. This is a TypeScript type, not a
guarantee that the yielded value is `undefined` during construction.

The object you return dictates the final value shape.

- **Parsing** executes the steps, collects yielded values, and fills your return
  layout.
- **Printing** matches your value against the layout to find data for each
  placeholder, then emits the steps.

A `Ref` is only a placeholder. You cannot inspect its fields or perform math on
it during `gen`. Testing `if (ref)` checks placeholder truthiness, not the
parsed value.

To map values, use `G.transform` with decode and encode callbacks on the
completed grammar. To validate or convert them with a Schema, use `G.via`.
`G.filter` checks a predicate in both directions.

Combinators that take a grammar are dual: `G.many(item)` and
`item.pipe(G.many())` are the same. Write callbacks data-first, as in
`G.filter(G.integer, (n) => n > 0, "positive")`, so `n` is inferred from the
grammar. In a `pipe` the callback has no input type yet and needs an annotation.

You must include every value-producing yield in the return layout, or explicitly
discard it by choosing a print representation with `G.skip(printAs)`.
Syntax-only yields do not need to be returned. This also applies to `seq` and
`as`, and is checked when the grammar is built.

A suspended grammar cannot be inspected until it resolves, so a gen that omits
one is checked when its thunk first resolves, not when the gen is built. A
recursive grammar with no value just works with `G.suspend(() => g)`.

## Values that depend on earlier values

Some formats define lengths or types dynamically. A later step can depend on an
earlier one by passing its `Ref`.

```ts
const netstring = G.gen(function*() {
  const length = yield* G.integer
  yield* G.literal(":")
  const payload = yield* G.take(length)
  yield* G.literal(",")
  return { length, payload }
})

G.parse(netstring, "5:hello,")
// Success: { length: 5, payload: "hello" }

G.print(netstring, { length: 3, payload: "hello" })
// Failure: .payload: expected 3 characters, got "hello"
```

This text variant of a netstring counts JavaScript UTF-16 code units, not
encoded bytes. Use `effect-grammar/Binary` for byte-oriented formats.

Printing verifies a dependency; it does not compute one unless you say how. To
have the printer compute the length automatically, wrap the payload in
`G.lengthPrefixed`:

```ts
const payload = G.lengthPrefixed(G.integer.pipe(G.suffix(":"))).pipe(
  G.suffix(","),
)

G.print(payload, "hello")
// Success: "5:hello,"
```

### Computed wire fields

A count is not always next to what it counts. In a DNS message, `qdcount` is
followed by three other counts before the questions. `G.derive(target, source,
compute)` declares the count as a function of another step, so the value carries
no count:

```ts
const query = G.gen(function*() {
  const id = yield* B.uint16
  const qdcount = yield* B.uint16
  const ancount = yield* B.uint16
  const questions = yield* question.pipe(G.repeat(qdcount))
  yield* G.derive(qdcount, questions, (all) => all.length)
  return { id, ancount, questions }
})
```

- **Printing** computes `compute(source)` and writes it where `qdcount` sits.
  Later steps such as `G.repeat(question, qdcount)` see the computed value.
- **Parsing** checks that the parsed `qdcount` equals `compute(questions)` with
  `Equal.equals`, and fails naming the step if it does not.
- `target` must be a whole step's `Ref`, and the gen may leave it out of its
  return. `source` is a `Ref` from the same gen, or one of its fields, and the
  gen must return it. Breaking either rule throws when the gen is built.
- If the return does hold `target`, printing checks it against the computed
  value instead of overwriting it.
- `G.codec` leaves derived fields out of the value schema.

`G.lengthPrefixed` and `G.countPrefixed` are small compositions of `G.derive`.

Other ways to use dependent values:

- `ref.field` is a `Ref` to a field of an object `Ref`, and `ref[0]` to a tuple
  item. It nests: `header.layout.size`. Fields named like `Object.prototype`
  members, such as `constructor`, are not reachable, and a `Ref` to a union that
  includes a primitive or `undefined` has no fields.
- `G.match(ref, { key: grammar, ... })` chooses grammar branches based on a
  string or number `Ref`.
- `G.countPrefixed` derives array item counts.
- `G.repeat(item, count)` accepts a number or a `Ref<number>`.

## Binary formats

`effect-grammar/Binary` provides operations for `Uint8Array`:

- Signed and unsigned integers at 8, 16, 32, and 64 bits.
- LEB128 `varuint` and zigzag `varint`.
- `float32`, `float64`, `bits`, and `bytes`.
- `ascii` and `utf8`, which wrap byte payload grammars for strings.

Fixed-width integers default to big-endian. Use a `le` suffix for little-endian
variants like `uint16le`. Fixed-width 64-bit integers yield `bigint` values.
`varuint` and `varint` yield numbers. `varuint` supports integers from `0`
through `Number.MAX_SAFE_INTEGER`. `varint` supports integers from `-(2 ** 52)`
through `2 ** 52 - 1`.

Shared combinators from the `effect-grammar` root work on both text and bytes.

```ts
import * as G from "effect-grammar"
import * as Binary from "effect-grammar/Binary"

const strings = G.lengthPrefixed(Binary.uint8).pipe(
  Binary.utf8,
  G.countPrefixed(Binary.uint8),
)

G.print(strings, ["€", "yo"])
// Success: bytes 02 03 e2 82 ac 02 79 6f
```

The first byte counts the array items. The following prefixes count encoded
UTF-8 bytes, so `"€"` takes 3 bytes.

`Binary.bytes(size)` checks a supplied size. `G.lengthPrefixed` computes the
encoded byte length when printing.

The root runners and `G.codec` follow the grammar's domain. A bytes grammar
parses and prints `Uint8Array`, and its codec encodes to `Uint8Array`. A neutral
grammar parses from whichever input it is given and prints text. Types keep text
and byte grammars separate, and a grammar that mixes both throws at
construction. `G.literal(":")` introduces text syntax. Use
`G.suffix(Binary.literal(0))` for explicit byte delimiters. `G.empty` is neutral
and works in both domains.

## Useful combinators

| Operation      | Text                            | Bytes                      |
| -------------- | ------------------------------- | -------------------------- |
| Structure      | `G.struct`, `G.tuple`, `G.gen`  | Shared `G` combinators     |
| Alternation    | `G.choice`, `G.optional`        | Shared `G` combinators     |
| Repetition     | `G.many`, `G.sepBy`, `G.repeat` | Shared `G` combinators     |
| Fixed syntax   | `G.literal("x")`                | `Binary.literal(0x78)`     |
| Payload size   | `G.take(size)`                  | `Binary.bytes(size)`       |
| Payload prefix | `G.lengthPrefixed(length)`      | `G.lengthPrefixed(length)` |
| Count prefix   | `G.countPrefixed(count)`        | Shared `G.countPrefixed`   |
| Runners        | `G.parse`, `G.print`            | `G.parse`, `G.print`       |

## Checked printing

`G.print` formats the value, then parses the entire output back through the
grammar. Printing fails if the parsed value does not equal the original (using
`Equal.equals`).

This verifies the value survives the round trip, not that its spelling is
preserved. For example, `G.integer` parses `"007"` to `7`, which prints as
`"7"`.

Sharing a grammar does not guarantee every value can print. For instance,
`G.transform` has separate `decode` and `encode` callbacks, but their types do
not prove `decode(encode(value))` equals `value`.

Checked printing catches violations for the supplied value. Use the
[law helpers](#testing-and-diagnostics) to test transformations across many
values.

### Skipping the final check

Because it parses the output again, checked printing costs an extra pass.
`G.print(grammar, value, { verify: false })` skips this final whole-grammar
verification but still enforces local constraints like regular expressions,
lengths, and filters. `G.codec(grammar, { verify: false })` does the same when
encoding.

### How a choice prints

`G.choice(branches, options?)` picks the branch to print in one of three ways:

- **By tag (O(1)):** when every branch returns a constant field under the same
  key with distinct values (`kind: "closed" | "open" | "suffix"`), printing
  reads that field and prints only the matching branch. Detection reads `gen`
  and `struct` layouts, `as`, and wrappers that keep the value. Pass `{ by:
  "kind" }` to name the field for branches behind `suspend` or `transform`;
  `choice` throws if a branch's tag cannot be read.
- **First (default otherwise):** takes the first branch that prints, without
  re-parsing it.
- **`{ backtrack: "roundTrip" }`:** reparses each printable candidate through
  the choice and keeps the first that returns an equal value, skipping tag
  detection unless `by` names a field. Use it for branches that genuinely
  overlap. It costs a parse per choice node, so nested choices print in
  quadratic time.

`G.print` performs the final whole-grammar verification with every mode, so a
value printed through the wrong branch is rejected rather than returned.

## Schema codecs

- `G.codec(grammar)` returns a `Schema.Codec<A, string>` for a text grammar and
  a `Schema.Codec<A, Uint8Array>` for a bytes grammar.

Codecs derive a value schema from the grammar:

- **Decoding** parses the input, then validates the result.
- **Encoding** validates the value, then prints it with checked printing.

Use `Schema.toType(codec)` to get only the value schema.

### What derives automatically

- **Structure:** products, `gen` layouts, constants, choices, optional fields,
  and recursion.
- **Constraints:** repetition bounds, labels, filters, full-match `regex`, and
  lengths for `take` and `Binary.bytes`.
- **Built-in values:** `integer`, binary integer ranges, floats, `bits`,
  `ascii`, and `utf8`.

Fields returned from `G.optional` are **required keys** whose value may be
`undefined`. `G.optional(inner, { default })` parses an absent value as the
default and prints the default as absent, so the field is never `undefined`.

For whitespace, `G.whitespace()` skips any run and prints nothing;
`G.whitespace(/\s+/, " ")` requires one and prints a space. `G.suffix(token,
trivia)` follows a token with such trivia.

Derivation does not rerun already constructed `gen` blocks or run decode,
encode, or predicate callbacks. It resolves suspension thunks, which may
construct and run new `gen` blocks.

### Schemas and transformations

`G.via(schema)` runs a `Schema.Codec<B, A>` over a grammar of `A`. Parsing
decodes, printing encodes, and `codec` derives from the schema's type side, so
one constraint holds on all three paths:

```ts
const port = G.integer.pipe(
  G.via(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
)

G.parse(port, "70000") // fails
G.print(port, 70000) // fails
Schema.decodeSync(G.codec(port))("70000") // throws
```

A schema built with `SchemaTransformation.transformOrFail` covers fallible
conversions, such as `Schema.fromJsonString(Schema.String)` over a quoted
string.

`G.transform({ to, decode, encode })` takes plain callbacks, and `to` is
required. Parsing validates the decoded value against `to`, printing validates
the value before `encode`, and `codec` derives from it:

```ts
const percent = G.regex(/\d+%/, "percent").pipe(
  G.transform({
    to: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
    decode: (text) => Number(text.slice(0, -1)),
    encode: (value) => `${value}%`,
  }),
)
```

Only the type side of `to` is used. `codec` includes `G.filter` predicates and
`G.via(check)` checks as schema checks, so a constraint stated once needs no
matching `to`.

`G.via` takes a schema, such as `Schema.fromJsonString(Schema.String)`, or a
check that keeps the type: `G.integer.pipe(G.via(Schema.isBetween({ minimum: 1,
maximum: 65535 })))` enforces the range in parse, print, and `codec`, with the
check's message.

`G.transform` and `G.via` cannot be read backwards. `to` does not steer choice
backtracking.

### Dependent values and printability

Values that depend on earlier ones become checks with Schema paths. A
`take(length)`, `repeat(count)`, or `match(kind, ...)` inside a `gen` is checked
against the bound value it reads. Failures include a path, such as `Expected 3
characters` at `["payload"]`.

Dependencies on references from an enclosing `gen` are **not part of the
schema** when those references cross into:

- A `choice` or `match` branch.
- An `optional` or repeated item.
- A transform or suspension.

An inner `gen` still derives checks for its own locally bound dependencies. For
example, wrapping the netstring grammar above in `G.optional` preserves its
length check.

The derived schema checks structure, **not printability**. Checked printing
still enforces excluded dependencies and rejects `encode` output that no longer
fits the grammar. Failures are reported as Schema issues at the value's path.

By default, derived structural schemas preserve excess object keys, which
printing rejects just as `G.print` does. Custom schemas can handle excess keys
differently.

### Explicit target schemas

Pass an explicit target schema to validate into a different type, add brands, or
use Schema transformations and services. The grammar's values must match the
target's encoded side:

```ts
const StrictEndpoint = G.codec(
  endpoint,
  Schema.Struct({ host: Schema.NonEmptyString, port: Schema.Int }),
)
```

With an explicit target, the output is validated against the target, not the
grammar's own derived schema.

### Recursive codec performance limits

Automatic codecs support recursive grammars, including parentheses that do not
change the returned value and nested objects or arrays.

**Both codec construction and value validation can become expensive** when many
mutually recursive alternatives are separated by filters or labels. The derived
schema can expand into many paths.

To manage the cost:

- **Reuse codecs.** Construct them once to avoid repeated derivation.
- **Supply a target schema.** `G.codec(grammar, target)` bypasses automatic
  derivation. The target must supply the value constraints you need.

An explicit target does not remove parser or printer recursion costs. It also
does not guarantee cheap target-schema validation.

Normalization assumes deterministic, non-mutating predicates. Deeply nested
values still face Effect's normal recursive-validation depth limits.

## Testing and diagnostics

`effect-grammar/testing` provides FastCheck properties and assertions to test
your grammar:

```ts
import * as Testing from "effect-grammar/testing"
import * as FastCheck from "effect/testing/FastCheck"

// Tests that printing and then parsing yields the same value
Testing.checkPrintParse(
  netstring,
  FastCheck.string().map((payload) => ({ length: payload.length, payload })),
)

// Tests that parsing and then printing yields canonical text
Testing.assertParsePrintCanonical(G.integer, "007")
// "7"
```

- `assertPrintParse` checks a single value.
- `checkCanonicalization` tests accepted inputs for value preservation and
  idempotent canonical output.
- The helpers work on text and bytes grammars. A bytes grammar takes and returns
  `Uint8Array`.

These helpers print with `{ verify: false }` so failures provide targeted
messages instead of failing at the printer's final check.

### Diagnostics

If your grammar behaves unexpectedly, `G.diagnose(grammar)` inspects its
structure and reports:

- Invalid reference scopes.
- Broken suspensions, including omitted gen steps that turn out to produce a
  value.
- Unbounded repetitions whose items can match empty input.

```ts
G.diagnose(G.regex(/a*/, "as").pipe(G.many()))
// Returns issues including _tag: "EmptyRepetition" on path ["inner"]
```

Diagnostics do not execute predicate or transform callbacks. Lazy suspension
thunks may run, and broken suspensions are reported.

An empty issues list does not prove all inputs parse or all values print.

## Exports

- `effect-grammar` – Combinators, text terminals, domain-polymorphic `parse`,
  `print`, `codec`, `lengthPrefixed`, `diagnose`.
- `effect-grammar/Binary` – Byte terminals, integers, bit layouts, and text
  encodings.
- `effect-grammar/testing` – Round-trip law assertions and properties for text
  and bytes.

## Further reading

- [examples/](examples/) – Working grammars for JSON, DNS queries, HTTP byte
  ranges, connection strings, and more.
- [Contributing](docs/contributing.md) – Checks, benchmarks, and test ownership.

## Background

`effect-grammar` sits between two traditional parser combinator styles.

- **Applicative parsers** can be inspected and run backwards but struggle with
  formats where later steps depend on earlier values.
- **Monadic parsers** allow arbitrary dependencies using opaque functions but
  hide the structure needed for printing.

By providing a constrained dependency system (`Ref`, `G.derive`, `G.match`),
this library keeps the grammar inspectable enough to reverse while remaining
expressive enough to handle length prefixes and tags.

Related work:

- Rendel and Ostermann, _Invertible Syntax Descriptions: Unifying Parsing and
  Pretty Printing_ (Haskell Symposium 2010)
- Jim, Mandelbaum and Walker, _Semantics and Algorithms for Data-dependent
  Grammars_ (POPL 2010)
- Mokhov, Lukyanov, Marlow and Dimino, _Selective Applicative Functors_
  (ICFP 2019)

## License

MIT
