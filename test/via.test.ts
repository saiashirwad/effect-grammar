import assert from "node:assert/strict"

import { describe, it } from "@effect/vitest"
import { Effect, Result, Schema } from "effect"

import { octet } from "../examples/grammars/ip.ts"
import * as G from "../src/index.ts"
import { parseFail, parseOk, printFail, printOk } from "./helpers.ts"

describe("G.via", () => {
  const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))
  const port = G.integer.pipe(G.via(Port))

  it.effect("rejects out-of-range values when parsing, printing, and deriving a codec", () =>
    Effect.gen(function*() {
      assert.equal(parseOk(port, "443"), 443)
      assert.equal(printOk(port, 443), "443")
      assert.match(parseFail(port, "70000").message, /between 1 and 65535/)
      assert.match(printFail(port, 70000).message, /between 1 and 65535/)
      const codec = G.codec(port)
      assert.equal(yield* Schema.decodeEffect(codec)("443"), 443)
      assert.ok(Result.isFailure(Schema.decodeResult(codec)("70000")))
      assert.ok(Result.isFailure(Schema.encodeUnknownResult(codec)(70000)))
    }))

  it.effect("reports a rejected value like a transform failure", () =>
    Effect.sync(() => {
      const grammar = G.seq(G.literal("port="), port.pipe(G.skip(1)))
      assert.equal(parseFail(grammar, "port=0").pos, 6)
    }))

  it.effect("round-trips a Schema transformation", () =>
    Effect.gen(function*() {
      const string = G.regex(/"(?:[^"\\]|\\.)*"/, "string").pipe(G.via(Schema.fromJsonString(Schema.String)))
      assert.equal(parseOk(string, String.raw`"a\"b"`), "a\"b")
      assert.equal(printOk(string, "a\"b"), String.raw`"a\"b"`)
      assert.ok(Result.isFailure(G.parse(string, "\"\\x\"")))
      const codec = G.codec(string)
      assert.equal(yield* Schema.decodeEffect(codec)(String.raw`"a\nb"`), "a\nb")
    }))
})

describe("G.transform", () => {
  it.effect("validates the decoded output when parsing and the input when printing", () =>
    Effect.sync(() => {
      const even = G.integer.pipe(
        G.transform({ to: Schema.Int.check(Schema.isMultipleOf(2)), decode: (n) => n * 3, encode: (n) => n / 3 }),
      )
      assert.equal(parseOk(even, "2"), 6)
      assert.match(parseFail(even, "1").message, /multiple of 2/)
      assert.match(printFail(even, 3).message, /multiple of 2/)
      assert.ok(Result.isFailure(Schema.decodeResult(G.codec(even))("1")))
    }))
})

describe("examples/ip", () => {
  it.effect("rejects an octet above 255 in parse and print", () =>
    Effect.sync(() => {
      assert.equal(parseOk(octet, "255"), 255)
      assert.ok(Result.isFailure(G.parse(octet, "300")))
      assert.ok(Result.isFailure(G.print(octet, 300)))
    }))
})
