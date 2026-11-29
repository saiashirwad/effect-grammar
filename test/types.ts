import { Schema } from "effect"

import * as G from "../src/index.ts"

const kindOf = G.literals("a", "b")

G.gen(function*() {
  const kind = yield* kindOf
  // @ts-expect-error a Ref is not a string
  const value = yield* kind === "a" ? G.integer : G.regex(/x/, "x")
  return { kind, value }
})

G.gen(function*() {
  const kind = yield* kindOf
  // @ts-expect-error missing case "b"
  const value = yield* G.match(kind, { a: G.integer })
  return { kind, value }
})

G.gen(function*() {
  const n = yield* G.optional(G.integer)
  // @ts-expect-error number | undefined is not a key
  const value = yield* G.match(n, { 1: G.integer })
  return { n, value }
})

G.gen(function*() {
  const w = yield* G.regex(/x/, "x")
  // @ts-expect-error Ref<string> is not Ref<number>
  const s = yield* G.take(w)
  return { w, s }
})

const g = G.gen(function*() {
  yield* G.literal("(")
  const n = yield* G.integer
  const tags = yield* G.regex(/[a-z]+/, "tag").pipe(G.many())
  yield* G.literal(")")
  return { n, tags }
})
const ok: G.Type<typeof g> = { n: 1, tags: ["a"] }
// @ts-expect-error n must be a number
const bad: G.Type<typeof g> = { n: "1", tags: [] }

const bare = G.gen(function*() {
  const n = yield* G.integer
  return n
})
const okBare: G.Type<typeof bare> = 1
const tuple = G.gen(function*() {
  const a = yield* G.integer
  const b = yield* G.regex(/x/, "x")
  return [a, b] as const
})
const okTuple: G.Type<typeof tuple> = [1, "x"]
// @ts-expect-error the tuple has two items
const badTuple: G.Type<typeof tuple> = [1]
const nested = G.gen(function*() {
  const a = yield* G.integer
  return { kind: "x", inner: { a } } as const
})
const okNested: G.Type<typeof nested> = { kind: "x", inner: { a: 1 } }
// @ts-expect-error kind is the literal "x"
const badNested: G.Type<typeof nested> = { kind: "y", inner: { a: 1 } }

const opt = G.gen(function*() {
  const port = yield* G.optional(G.integer)
  return { port }
})
const okOpt: G.Type<typeof opt> = { port: undefined }

const matched = G.gen(function*() {
  const kind = yield* kindOf
  const value = yield* G.match(
    kind,
    { a: G.integer, b: G.regex(/x/, "x") },
  )
  return { kind, value }
})
const okMatched: G.Type<typeof matched> = { kind: "a", value: 1 }
const okMatchedB: G.Type<typeof matched> = { kind: "b", value: "x" }

const header = G.gen(function*() {
  const kind = yield* kindOf
  const size = yield* G.integer
  return { kind, size }
})
G.gen(function*() {
  const h = yield* header
  const body = yield* G.match(
    h.kind,
    { a: G.take(h.size), b: G.integer.pipe(G.repeat(h.size)) },
  )
  const kindRef: G.Ref<"a" | "b"> = h.kind
  const sizeRef: G.Ref<number> = h.size
  void kindRef
  void sizeRef
  // @ts-expect-error no such property
  void h.nope
  // @ts-expect-error a number ref has no fields
  void h.size.nope
  // oxlint-disable-next-line typescript/no-misused-spread -- Verify that spreading loses the opaque ref type.
  const spread = { ...h }
  // @ts-expect-error spreading a ref does not preserve its opaque identity
  const copied: G.Ref<G.Type<typeof header>> = spread
  void copied
  return { h, body }
})

const s: G.Grammar<void> = G.gen(function*() {
  yield* G.literal("a")
})

// @ts-expect-error bare value grammar
G.seq(G.literal("a"), G.integer)

// @ts-expect-error integer is not silent
G.integer.pipe(G.as(1))

const s2: G.Grammar<void> = G.seq("a", G.optional(G.literal("b").pipe(G.between("<", ">"))))

const voidChoice: G.Grammar<void> = G.choice([G.literal("a"), G.literal("b")])

// @ts-expect-error a choice needs at least one branch
G.choice([])
// @ts-expect-error unknown backtrack policy
G.choice([G.integer], { backtrack: "checked" })
const choiceBranches = [G.integer, G.literal("x").pipe(G.as("x"))] as const
const choicePolicy: G.ChoiceOptions = { backtrack: "roundTrip" }
const policyChoice: G.Grammar<number | "x"> = G.choice(choiceBranches, choicePolicy)
void policyChoice

const wordGrammar = G.regex(/[a-z]+/, "word")
// @ts-expect-error Grammar is invariant because printing consumes its value
const widenedGrammar: G.Grammar<unknown> = wordGrammar
// @ts-expect-error the interpreter node is private
void wordGrammar.node

// eslint-disable-next-line unicorn/no-thenable -- Verifies reserved then property typing.
const reservedHeader = G.literal("h").pipe(G.as({ then: "a" as const }))
G.gen(function*() {
  const value = yield* reservedHeader
  const body = yield* G.match(value.then, { a: G.integer })
  return { value, body }
})

void [
  ok,
  bad,
  okBare,
  okTuple,
  badTuple,
  okNested,
  badNested,
  okOpt,
  okMatched,
  okMatchedB,
  s,
  s2,
  voidChoice,
  widenedGrammar,
]

const plainTagged = G.gen(function*() {
  const v = yield* G.regex(/a/, "a")
  return { kind: "plain" as const, v }
})
const otherTagged = G.gen(function*() {
  const v = yield* G.regex(/b/, "b")
  return { kind: "other" as const, v }
})
const onGrammar = G.choice([plainTagged, otherTagged])
const onValue: G.Type<typeof onGrammar> = { kind: "plain", v: "a" }
// @ts-expect-error the value must be one of the branch values
const onBad: G.Type<typeof onGrammar> = { kind: "third", v: "a" }
void onBad
void onValue

type Variant = { readonly kind: "a"; readonly n: 0 } | { readonly kind: "b"; readonly n: number }
const variant = G.struct({
  kind: G.choice([G.literal("a").pipe(G.as("a")), G.literal("b").pipe(G.as("b"))]),
  n: G.integer,
}).pipe(
  G.filter(
    (value: { readonly kind: "a" | "b"; readonly n: number }): value is Variant => value.kind === "b" || value.n === 0,
    "variant",
  ),
)
const merged = G.gen(function*() {
  const v = yield* variant
  const id = yield* G.integer
  return { v, id }
}).pipe(
  G.transform({
    // SAFETY: a type-level test; the schema is never run.
    to: Schema.Unknown as Schema.Schema<Variant & { readonly id: number }>,
    decode: ({ v, id }) => ({ ...v, id }),
    encode: ({ id, ...v }) => ({ v, id }),
  }),
)
const mergedValue: G.Type<typeof merged> = { kind: "b", n: 42, id: 7 }
// @ts-expect-error kind "a" requires n to be 0
const mergedBad: G.Type<typeof merged> = { kind: "a", n: 42, id: 7 }
void mergedValue
void mergedBad

// Dual combinators: data-first infers callbacks from the grammar; data-last matches data-first.
type Same<X, Y> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false
const positive = G.filter(G.integer, (n) => {
  const inferred: number = n
  return inferred > 0
}, "positive")
const manyPipe = G.integer.pipe(G.many())
const manyData = G.many(G.integer)
const manyOptions = G.many(G.integer, { min: 1 })
const sepPipe = G.integer.pipe(G.sepBy(","))
const sepData = G.sepBy(G.integer, ",")
const asPipe = G.empty.pipe(G.as(1))
const asData = G.as(G.empty, 1)
const dualSame: [
  Same<typeof manyPipe, typeof manyData>,
  Same<typeof manyData, typeof manyOptions>,
  Same<typeof sepPipe, typeof sepData>,
  Same<typeof asPipe, typeof asData>,
  Same<typeof positive, G.Grammar<number>>,
] = [true, true, true, true, true]
void dualSame

const optionalData = G.optional(G.integer)
const optionalDefault = G.optional(G.integer, { default: 0 })
const optionalPipe = G.integer.pipe(G.optional())
const optionalPipeDefault = G.integer.pipe(G.optional({ default: 0 }))
const optionalSame: [
  Same<typeof optionalData, G.Grammar<number | undefined>>,
  Same<typeof optionalPipe, G.Grammar<number | undefined>>,
  Same<typeof optionalDefault, G.Grammar<number>>,
  Same<typeof optionalPipeDefault, G.Grammar<number>>,
] = [true, true, true, true]
void optionalSame
// @ts-expect-error the default must match the grammar's type
G.optional(G.integer, { default: "x" })

const viaCheck = G.integer.pipe(G.via(Schema.isBetween({ minimum: 1, maximum: 65535 })))
const viaCheckData = G.via(G.integer, Schema.isInt())
const viaSame: [Same<typeof viaCheck, G.Grammar<number>>, Same<typeof viaCheckData, G.Grammar<number>>] = [true, true]
void viaSame
// @ts-expect-error a number check does not apply to a string grammar
G.via(G.regex(/x/, "x"), Schema.isInt())
