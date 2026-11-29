import assert from "node:assert/strict"

import { describe, it } from "@effect/vitest"
import { Effect, Result, Schema } from "effect"
import * as FastCheck from "effect/testing/FastCheck"

import * as B from "../src/binary.ts"
import * as G from "../src/index.ts"
import { assertParsePrintCanonical, assertPrintParse, checkCanonicalization, checkPrintParse } from "../src/testing.ts"

const record = G.gen(function*() {
  yield* B.literal(0xca)
  const id = yield* B.uint16
  const name = yield* G.lengthPrefixed(B.uint8)
  return { id, name }
})

describe("root runners on a bytes grammar", () => {
  it.effect("parse, print, and unverified print take and return Uint8Array", () =>
    Effect.sync(() => {
      const bytes = Uint8Array.of(0xca, 0x01, 0x02, 2, 0x68, 0x69)
      const parsed = Result.getOrThrow(G.parse(record, bytes))
      assert.equal(parsed.id, 0x0102)
      assert.deepEqual(parsed.name, Uint8Array.of(0x68, 0x69))
      assert.deepEqual(Result.getOrThrow(G.print(record, parsed)), bytes)
      assert.deepEqual(Result.getOrThrow(G.print(record, parsed, { verify: false })), bytes)
    }))

  it.effect("parse rejects a mismatched input with a ParseError", () =>
    Effect.sync(() => {
      // @ts-expect-error a bytes grammar parses bytes
      const text = G.parse(B.uint8, "a")
      assert.ok(Result.isFailure(text))
      // @ts-expect-error a text grammar parses text
      const bytes = G.parse(G.integer, Uint8Array.of(49))
      assert.ok(Result.isFailure(bytes))
    }))

  it.effect("codec encodes to Uint8Array", () =>
    Effect.gen(function*() {
      const codec = G.codec(record, { identifier: "Record" })
      const value = yield* Schema.decodeEffect(codec)(Uint8Array.of(0xca, 0, 7, 1, 0x7a))
      assert.equal(value.id, 7)
      assert.deepEqual(yield* Schema.encodeEffect(codec)(value), Uint8Array.of(0xca, 0, 7, 1, 0x7a))
    }))

  it.effect("lengthPrefixed takes characters in text and bytes in binary", () =>
    Effect.sync(() => {
      const text = G.lengthPrefixed(G.integer.pipe(G.suffix(":")))
      assert.equal(Result.getOrThrow(G.parse(text, "2:hi")), "hi")
      assert.equal(Result.getOrThrow(G.print(text, "hi")), "2:hi")
      const bytes = G.lengthPrefixed(B.uint8)
      assert.deepEqual(Result.getOrThrow(G.parse(bytes, Uint8Array.of(2, 1, 2))), Uint8Array.of(1, 2))
      assert.deepEqual(Result.getOrThrow(G.print(bytes, Uint8Array.of(1, 2))), Uint8Array.of(2, 1, 2))
    }))
})

describe("neutral grammars", () => {
  const neutral = G.empty.pipe(G.as(1))

  it.effect("parse from the input's runtime type", () =>
    Effect.sync(() => {
      assert.equal(Result.getOrThrow(G.parse(neutral, "")), 1)
      assert.equal(Result.getOrThrow(G.parse(neutral, new Uint8Array())), 1)
      assert.ok(Result.isFailure(G.parse(neutral, "x")))
      assert.ok(Result.isFailure(G.parse(neutral, Uint8Array.of(0))))
    }))

  it.effect("print as text", () =>
    Effect.sync(() => {
      assert.equal(Result.getOrThrow(G.print(neutral, 1)), "")
      assert.equal(Result.getOrThrow(G.print(neutral, 1, { verify: false })), "")
    }))

  it.effect("codec encodes to string", () =>
    Effect.gen(function*() {
      const codec = G.codec(neutral)
      assert.equal(yield* Schema.decodeEffect(codec)(""), 1)
      assert.equal(yield* Schema.encodeEffect(codec)(1), "")
    }))
})

describe("domain tracking", () => {
  it.effect("a grammar that mixes text and bytes terminals throws at construction", () =>
    Effect.sync(() => {
      assert.throws(() => G.seq(B.literal(1), G.literal("x")), /mixes text and bytes/)
      assert.throws(() => G.choice([B.uint8, G.integer]), /mixes text and bytes/)
      assert.throws(() =>
        G.gen(function*() {
          yield* B.literal(1)
          yield* G.literal("x")
        }), /mixes text and bytes/)
    }))
})

describe("testing helpers on a bytes grammar", () => {
  it.effect("check laws over Uint8Array input and output", () =>
    Effect.sync(() => {
      assertPrintParse(B.uint16, 0x0102)
      assert.deepEqual(assertParsePrintCanonical(B.varuint, Uint8Array.of(0x81, 0)), Uint8Array.of(1))
      checkPrintParse(B.uint16, FastCheck.integer({ min: 0, max: 0xffff }))
      checkCanonicalization(B.uint8, FastCheck.uint8Array({ minLength: 1, maxLength: 1 }))
      assert.throws(() => assertParsePrintCanonical(B.uint16, Uint8Array.of(1)), /parse failed for hex\[01\]/)
    }))
})
