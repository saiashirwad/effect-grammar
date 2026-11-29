import assert from "node:assert/strict"

import { describe, it } from "@effect/vitest"
import { Effect, Result, Schema } from "effect"
import * as FastCheck from "effect/testing/FastCheck"

import * as Grammar from "../src/index.ts"
import { assertRoundTrip } from "./helpers.ts"

type Nested = number | ReadonlyArray<Nested>

const trivia = Grammar.whitespace()
const symbol = (value: string) => Grammar.literal(value).pipe(Grammar.suffix(trivia))

const nested: Grammar.Grammar<Nested> = Grammar.suspend(() =>
  Grammar.choice([
    Grammar.integer,
    nested.pipe(
      Grammar.sepBy(symbol(",")),
      Grammar.between(symbol("["), symbol("]")),
      Grammar.transform({
        // SAFETY: the callbacks pass the value through; the filter below checks it is an array.
        to: Schema.Unknown as Schema.Schema<Nested>,
        decode: (a): Nested => a,
        // SAFETY: `sepBy` yields an array and `encode` only runs on values that passed the `Array.isArray` filter.
        encode: (a) => a as ReadonlyArray<Nested>,
      }),
      Grammar.filter((a: Nested): boolean => Array.isArray(a), "array"),
    ),
  ])
)

const nestedArb: FastCheck.Arbitrary<Nested> = FastCheck.letrec<{ nested: Nested }>((tie) => ({
  nested: FastCheck.oneof(
    { depthSize: "small" },
    FastCheck.integer({ min: -1000, max: 1000 }),
    FastCheck.array(tie("nested"), { maxLength: 4 }),
  ),
})).nested

const endpoint = Grammar.gen(function*() {
  yield* Grammar.literal("https://")
  const host = yield* Grammar.regex(/[a-z][a-z0-9.-]*/, "host")
  const port = yield* Grammar.integer.pipe(Grammar.prefix(":"), Grammar.optional())
  const path = yield* Grammar.regex(/[a-z0-9]+/, "segment").pipe(Grammar.prefix("/"), Grammar.many())
  return { host, port, path }
})

const netstring = Grammar.gen(function*() {
  const length = yield* Grammar.integer
  yield* Grammar.literal(":")
  const payload = yield* Grammar.take(length)
  yield* Grammar.literal(",")
  return { length, payload }
})

const endpointArb = FastCheck.record({
  host: FastCheck.stringMatching(/^[a-z][a-z0-9.-]{0,12}$/),
  port: FastCheck.option(FastCheck.integer({ min: 0, max: 65535 }), { nil: undefined }),
  path: FastCheck.array(FastCheck.stringMatching(/^[a-z0-9]{1,6}$/), { maxLength: 4 }),
})

describe("round-trip law: parse(print(a)) == a", () => {
  it.effect("integer", () =>
    Effect.sync(() => {
      FastCheck.assert(
        FastCheck.property(FastCheck.integer({ min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }), (n) => {
          assertRoundTrip(Grammar.integer, n)
        }),
      )
    }))

  it.effect("nested integer lists with lexemes", () =>
    Effect.sync(() => {
      FastCheck.assert(
        FastCheck.property(nestedArb, (value) => {
          assertRoundTrip(nested, value)
        }),
      )
    }))

  it.effect("gen grammar with optional and repeated bindings", () =>
    Effect.sync(() => {
      FastCheck.assert(
        FastCheck.property(endpointArb, (value) => {
          assertRoundTrip(endpoint, value)
        }),
      )
    }))

  it.effect("gen grammar with a length prefix", () =>
    Effect.sync(() => {
      FastCheck.assert(
        FastCheck.property(FastCheck.string({ maxLength: 64 }), (payload) => {
          assertRoundTrip(netstring, { length: payload.length, payload })
        }),
      )
    }))
})

describe("derived codec law: decode(encode(a)) == a", () => {
  it.effect("gen grammar with optional and repeated bindings", () =>
    Effect.sync(() => {
      const codec = Grammar.codec(endpoint)
      FastCheck.assert(
        FastCheck.property(endpointArb, (value) => {
          const text = Result.getOrThrow(Schema.encodeResult(codec)(value))
          assert.deepEqual(Result.getOrThrow(Schema.decodeResult(codec)(text)), { ...value })
        }),
      )
    }))

  it.effect("a length dependency agrees with checked printing", () =>
    Effect.sync(() => {
      const codec = Grammar.codec(netstring)
      FastCheck.assert(
        FastCheck.property(FastCheck.nat(8), FastCheck.string({ maxLength: 8 }), (length, payload) => {
          const consistent = length === payload.length
          assert.equal(Result.isSuccess(Schema.encodeResult(codec)({ length, payload })), consistent)
          assert.equal(Result.isSuccess(Grammar.print(netstring, { length, payload })), consistent)
        }),
      )
    }))
})
