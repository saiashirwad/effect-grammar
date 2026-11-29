// This fixture is also compiled against the installed package declarations.
import { Context, Effect, Result, Schema, SchemaTransformation } from "effect"

import * as B from "../src/binary.ts"
import * as G from "../src/index.ts"
import * as Testing from "../src/testing.ts"

type Equals<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false

const input = Uint8Array.of(1)

G.parse(G.integer, "1")
G.codec(G.integer, Schema.Finite)
G.parse(B.uint8, input)
G.print(B.uint8, 1)
G.codec(B.uint8, Schema.Finite)
// @ts-expect-error text terminals cannot run on bytes
G.parse(G.integer, input)
// @ts-expect-error byte terminals cannot run on text
G.parse(B.uint8, "1")

const printedText: Result.Result<string, G.PrintError> = G.print(G.integer, 1)
const printedBytes: Result.Result<Uint8Array, G.PrintError> = G.print(B.uint8, 1)
const uncheckedBytes: Result.Result<Uint8Array, G.PrintError> = G.printUnchecked(B.uint8, 1)
const bytesCodecEncoded: Equals<(typeof bytesCodec)["Encoded"], Uint8Array> = true
const bytesCodec = G.codec(B.uint8, Schema.Finite)
void [printedText, printedBytes, uncheckedBytes, bytesCodecEncoded]
// @ts-expect-error the default Grammar domain is text
const wrongAnnotation: G.Grammar<number> = B.uint8
// @ts-expect-error A remains invariant even for neutral grammars
const widened: G.Grammar<number, never> = G.empty.pipe(G.as(1))
void [wrongAnnotation, widened]

const neutral: G.Grammar<void, never> = G.empty
G.parse(neutral, "")
G.parse(neutral, input)
G.print(G.tuple(), [])
G.print(G.tuple(), [])
G.print(G.struct({}), {})
G.print(G.struct({}), {})
G.print(G.seq(), undefined)
G.print(G.seq(), undefined)
// oxlint-disable-next-line require-yield -- a yield-free grammar is deliberately neutral
const constant = G.gen(function*() {
  return { kind: "empty" } as const
})
const constantDomain: Equals<typeof constant, G.Grammar<{ kind: "empty" }, never>> = true
void constantDomain
G.parse(constant, "")
G.parse(constant, input)
G.parse(G.choice([B.uint8, G.empty.pipe(G.as(0))]), input)
G.parse(G.choice([G.integer, G.empty.pipe(G.as(0))]), "1")
G.parse(B.uint8.pipe(G.prefix(G.empty), G.suffix(G.empty)), input)
G.parse(B.uint8.pipe(G.between(B.literal(1), B.literal(2))), input)

const bytesGen = G.gen(function*() {
  yield* B.literal(1)
  const size = yield* B.uint8
  const body = yield* B.bytes(size)
  return { size, body }
})
G.parse(bytesGen, input)
// @ts-expect-error gen preserves the domain of every yield
G.parse(bytesGen, "")
const mixedGen = G.gen(function*() {
  yield* G.literal("")
  return yield* B.uint8
})
// @ts-expect-error even a discarded text yield imposes text domain
G.parse(mixedGen, input)
// @ts-expect-error the byte yield also remains in the domain
G.parse(mixedGen, "")

const nested = G.struct({ values: G.tuple(B.uint8, G.struct({ word: B.uint16 })) })
G.parse(nested, input)
// @ts-expect-error nested products preserve byte domain
G.parse(nested, "")
const mixedProduct = G.struct({ values: G.tuple(B.uint8, G.struct({ word: G.integer })) })
// @ts-expect-error nested mixed products cannot run as bytes
G.parse(mixedProduct, input)
// @ts-expect-error nested mixed products cannot run as text
G.parse(mixedProduct, "")

const mixedChoice = G.choice([B.uint8, G.integer], { print: "roundTrip" })
// @ts-expect-error contextual runner inference cannot erase a mixed branch domain
G.parse(G.choice([B.uint8, G.integer]), input)
// @ts-expect-error contextual codec inference cannot erase a mixed branch domain
G.codec(G.choice([G.integer, B.uint8]), Schema.Finite)
// @ts-expect-error choice cannot widen its domain into a byte runner
G.parse(mixedChoice, input)
// @ts-expect-error choice cannot widen its domain into a text runner
G.parse(mixedChoice, "")
// @ts-expect-error mixed codec input is rejected too
G.codec(mixedChoice, Schema.Finite)
// @ts-expect-error mixed codec input is rejected too
G.codec(mixedChoice, Schema.Finite)

const binaryChoice = G.taggedChoice("kind", [
  ["byte", B.uint8],
  ["word", B.uint16],
])
G.parse(binaryChoice, input)
const mixedTagged = G.taggedChoice("kind", [
  ["byte", B.uint8],
  ["text", G.integer],
])
// @ts-expect-error taggedChoice preserves all branch domains
G.parse(mixedTagged, input)
const binaryDispatch = G.dispatch("kind", [["byte", G.struct({ kind: B.literal(1).pipe(G.as("byte")), n: B.uint8 })]])
G.parse(binaryDispatch, input)
const mixedDispatch = G.dispatch("kind", [
  ["byte", G.struct({ kind: B.literal(1).pipe(G.as("byte")), n: B.uint8 })],
  ["text", G.struct({ kind: G.literal("t").pipe(G.as("text")), n: G.integer })],
])
// @ts-expect-error dispatch preserves all branch domains
G.parse(mixedDispatch, input)

const matched = G.gen(function*() {
  const kind = yield* B.uint8.pipe(G.filter((n): n is 1 | 2 => n === 1 || n === 2, "kind"))
  const value = yield* G.match(kind, [
    [1, B.uint8],
    [2, B.uint16],
  ])
  return { kind, value }
})
G.parse(matched, input)
const mixedMatch = G.gen(function*() {
  const kind = yield* B.literal(1).pipe(G.as(1))
  const value = yield* G.match(kind, [[1, G.integer]])
  return { kind, value }
})
// @ts-expect-error match branches contribute their domain to gen
G.parse(mixedMatch, input)

G.parse(B.uint8.pipe(G.sepBy(B.literal(0))), input)
// @ts-expect-error string separators impose text domain
G.parse(B.uint8.pipe(G.sepBy(",")), input)
// @ts-expect-error mixed separators are also unexecutable as text
G.parse(B.uint8.pipe(G.sepBy(",")), "")
// @ts-expect-error empty string delimiters are text, use G.empty for neutrality
G.parse(B.uint8.pipe(G.prefix("")), input)
// @ts-expect-error suffix preserves the delimiter domain
G.parse(B.uint8.pipe(G.suffix("!")), input)
// @ts-expect-error between preserves both delimiter domains
G.parse(B.uint8.pipe(G.between(B.literal(1), ")")), input)
// @ts-expect-error sequence includes every part's domain
G.parse(G.seq(B.literal(1), G.literal("x")), input)

const refined: G.Grammar<1 | 2, "bytes"> = B.uint8.pipe(G.filter((n): n is 1 | 2 => n === 1 || n === 2, "one or two"))
const filtered: G.Grammar<1 | 2, "bytes"> = refined.pipe(G.filter((n: number) => n > 0, "positive"))
const transformed: G.Grammar<string, "bytes"> = filtered.pipe(
  G.transform({ to: Schema.String, decode: String, encode: (): 1 | 2 => 1 }),
)
const fallible: G.Grammar<string, "bytes"> = transformed.pipe(G.via(Schema.String))
G.parse(fallible.pipe(G.label("value"), G.skip("1")), input)
G.parse(B.uint8.pipe(G.many(), G.optional), input)
G.parse(B.uint8.pipe(G.repeat(2)), input)
G.parse(B.uint8.pipe(G.optional, G.defaulted(0)), input)
G.parse(G.flag(B.literal(1)), input)
// @ts-expect-error filters cannot erase the byte domain
G.parse(filtered, "")
// @ts-expect-error transformations cannot erase mixed domains
G.parse(mixedChoice.pipe(G.transform({ to: Schema.String, decode: String, encode: Number })), input)
// @ts-expect-error repetitions cannot erase mixed domains
G.parse(mixedChoice.pipe(G.many()), input)
// @ts-expect-error optional cannot erase mixed domains
G.parse(G.optional(mixedChoice), input)
// @ts-expect-error skip cannot erase mixed domains
G.parse(mixedChoice.pipe(G.skip(0)), input)
G.parse(
  // @ts-expect-error suspend cannot erase mixed domains
  G.suspend(() => mixedChoice),
  input,
)

type Tree = { readonly value: number; readonly children: ReadonlyArray<Tree> }
const tree: G.Grammar<Tree, "bytes"> = G.suspend(() =>
  G.struct({ value: B.uint8, children: tree.pipe(G.countPrefixed(B.uint8)) })
)
G.parse(tree, input)
const textTree: G.Grammar<Tree> = G.suspend(() =>
  G.struct({ value: G.integer, children: textTree.pipe(G.countPrefixed(G.integer)) })
)
G.parse(textTree, "")
// @ts-expect-error recursive byte annotations remain byte-only
G.parse(tree, "")
// @ts-expect-error count prefix and item must agree at the runner
G.parse(B.uint8.pipe(G.countPrefixed(G.integer)), input)
const textPrefixed: Equals<typeof textPrefixedGrammar, G.Grammar<string, "text">> = true
const textPrefixedGrammar = G.lengthPrefixed(G.integer)
const bytesPrefixedGrammar = G.lengthPrefixed(B.uint8)
const bytesPrefixed: Equals<typeof bytesPrefixedGrammar, G.Grammar<Uint8Array, "bytes">> = true
// @ts-expect-error a length-prefixed text body cannot run on bytes
G.parse(textPrefixedGrammar, input)
// @ts-expect-error a length-prefixed byte body cannot run on text
G.parse(bytesPrefixedGrammar, "")
void [textPrefixed, bytesPrefixed]
// @ts-expect-error UTF-8 changes the value type, not the input/output domain
G.parse(B.utf8(B.bytes(1)), "x")

Testing.assertPrintParse(B.uint8, 1)
Testing.assertPrintParse(G.integer, 1)
Testing.assertParsePrintCanonical(B.uint8, input)
const canonicalBytes: Uint8Array = Testing.assertParsePrintCanonical(B.uint8, input)
const canonicalText: string = Testing.assertParsePrintCanonical(G.integer, "1")
// @ts-expect-error law helpers take the input type of the grammar's domain
Testing.assertParsePrintCanonical(B.uint8, "1")
// @ts-expect-error law helpers take the input type of the grammar's domain
Testing.assertParsePrintCanonical(G.integer, input)
// @ts-expect-error law helpers reject mixed domains
Testing.assertPrintParse(G.choice([B.uint8, G.integer]), 1)
void [canonicalBytes, canonicalText]

const derivedText = G.codec(G.integer)
const derivedBytes = G.codec(bytesGen)
const derivedTextIsExact: Equals<typeof derivedText, Schema.Codec<number, string>> = true
const derivedBytesIsExact: Equals<
  typeof derivedBytes,
  Schema.Codec<{ size: number; body: Uint8Array }, Uint8Array>
> = true
void [derivedTextIsExact, derivedBytesIsExact]
// @ts-expect-error derived codecs reject mixed domains
G.codec(mixedChoice)

const declared = G.integer.pipe(G.transform({ to: Schema.Literals([1, 2]), decode: (n) => n, encode: (n) => n }))
const declaredIsNumber: Equals<typeof declared, G.Grammar<number>> = true
const decodedFrom = G.regex(/\d+/).pipe(G.transform({ to: Schema.FiniteFromString, decode: Number, encode: String }))
const decodedFromIsNumber: Equals<typeof decodedFrom, G.Grammar<number>> = true
void [declaredIsNumber, decodedFromIsNumber]
// @ts-expect-error `to` describes the decoded value
G.integer.pipe(G.transform({ to: Schema.String, decode: (n: number) => n, encode: (n: number) => n }))
// @ts-expect-error `via` takes the schema of the parsed value
G.integer.pipe(G.via(Schema.String))
const viaNumber = G.regex(/\d+/).pipe(G.via(Schema.FiniteFromString))
const viaIsNumber: Equals<typeof viaNumber, G.Grammar<number>> = true
void viaIsNumber

class Prefix extends Context.Service<Prefix, string>()("test/Prefix") {}
const prefixed = Schema.Finite.pipe(Schema.decodeTo(
  Schema.String,
  SchemaTransformation.transformOrFail({
    decode: (n: number) => Effect.map(Prefix, (prefix) => `${prefix}${n}`),
    encode: (s: string) => Effect.succeed(Number(s)),
  }),
))
const explicit = G.codec(G.integer, prefixed)
const explicitServices: Equals<typeof explicit["DecodingServices"], Prefix> = true
const explicitEncoded: Equals<typeof explicit["Encoded"], string> = true
const explicitType: Equals<typeof explicit["Type"], string> = true
void [explicitServices, explicitEncoded, explicitType]

const neutralPrinted: Result.Result<string, G.PrintError> = G.print(G.empty, undefined)
const neutralCodec: Equals<(typeof neutralCodecSchema)["Encoded"], string> = true
const neutralCodecSchema = G.codec(G.empty)
void [neutralPrinted, neutralCodec]
