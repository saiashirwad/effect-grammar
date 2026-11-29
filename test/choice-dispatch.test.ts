import assert from "node:assert/strict"

import { describe, it } from "@effect/vitest"
import { Effect, Result, Schema } from "effect"

import * as G from "../src/index.ts"
import { anything, assertRoundTrip, hashed, number, parseOk, plain, printOk, symbol, word, wrong } from "./helpers.ts"

const bare = G.regex(/\w+/, "word")
const quoted = G.regex(/[^"]*/, "text").pipe(G.between("\"", "\""))

describe("choice prints the first branch that prints by default", () => {
  const g = G.choice([plain, hashed])

  it.effect("mis-prints a hashed value as plain", () =>
    Effect.sync(() => {
      assert.equal(Result.getOrThrow(G.print(g, wrong, { verify: false })), "x")
      assert.deepEqual(parseOk(g, "x"), { kind: "plain", value: "x" })
    }))

  it.effect("print rejects output that reads back as another value", () =>
    Effect.sync(() => {
      const r = G.print(g, wrong)
      assert.ok(Result.isFailure(r))
      assert.equal(
        r.failure.message,
        "{\"kind\":\"hashed\",\"value\":\"x\"} prints as \"x\", which reads back as {\"kind\":\"plain\",\"value\":\"x\"}",
      )
    }))

  it.effect("keeps a bare word that reads back as a number", () =>
    Effect.sync(() => {
      const grammar = G.choice([G.integer, bare, quoted])
      assert.equal(Result.getOrThrow(G.print(grammar, "123", { verify: false })), "123")
      const result = G.print(grammar, "123")
      assert.ok(Result.isFailure(result))
      assert.equal(result.failure.issue._tag, "RoundTrip")
    }))
})

describe("backtrack roundTrip selects a branch that reads back", () => {
  const g = G.choice([plain, hashed], { backtrack: "roundTrip" })

  it.effect("fixes an overlapping grammar that default printing gets wrong", () =>
    Effect.sync(() => {
      const first = G.print(G.choice([plain, hashed]), wrong)
      assert.ok(Result.isFailure(first))
      assert.equal(first.failure.issue._tag, "RoundTrip")
      assert.equal(printOk(g, wrong), "#x")
      assert.equal(Result.getOrThrow(G.print(g, wrong, { verify: false })), "#x")
      assert.equal(printOk(g, { kind: "plain", value: "x" } as const), "x")
    }))

  it.effect("falls through a bare word that reads back as a number", () =>
    Effect.sync(() => {
      const grammar = G.choice([G.integer, bare, quoted], { backtrack: "roundTrip" })
      assert.equal(printOk(grammar, "123"), "\"123\"")
      assert.equal(printOk(grammar, "abc"), "abc")
      assert.equal(printOk(grammar, 123), "123")
    }))

  it.effect("explains a value no branch can print faithfully", () =>
    Effect.sync(() => {
      const atom = G.choice([number, symbol], { backtrack: "roundTrip" })
      const r = G.print(atom, { kind: "symbol", value: "42" })
      assert.ok(Result.isFailure(r))
      assert.equal(
        r.failure.message,
        [
          "no choice branch accepts {\"kind\":\"symbol\",\"value\":\"42\"}:",
          "  transform: prints as \"42\", which reads back as {\"kind\":\"number\",\"value\":42}",
          "  transform: prints as \"42\", which reads back as {\"kind\":\"number\",\"value\":42}",
        ].join("\n"),
      )
    }))

  it.effect("uses parent refs for local candidate checks inside wrappers", () =>
    Effect.sync(() => {
      const grammar = G.gen(function*() {
        const size = yield* G.integer.pipe(G.suffix(":"))
        const payload = G.take(size).pipe(G.filter((value: string) => /^[a-z]+$/.test(value), "word"))
        const plain = payload.pipe(
          G.transform({
            to: anything<{ readonly kind: "plain"; readonly value: string }>(),
            decode: (value) => ({ kind: "plain" as const, value }),
            encode: (value) => value.value,
          }),
        )
        const hashed = payload.pipe(
          G.prefix("#"),
          G.transform({
            to: anything<{ readonly kind: "hashed"; readonly value: string }>(),
            decode: (value) => ({ kind: "hashed" as const, value }),
            encode: (value) => value.value,
          }),
        )
        const body = yield* G.choice([plain, hashed], { backtrack: "roundTrip" }).pipe(G.between("[", "]"))
        return { size, body }
      })
      const value = { size: 1, body: wrong }
      assert.deepEqual(G.diagnose(grammar), [])
      assert.equal(Result.getOrThrow(G.print(grammar, value, { verify: false })), "1:[#x]")
      assert.equal(printOk(grammar, value), "1:[#x]")
    }))
})

describe("print verification", () => {
  it.effect("is the whole-grammar round-trip guarantee", () =>
    Effect.sync(() => {
      const grammar = G.tuple(G.choice([G.integer], { backtrack: "roundTrip" }), G.integer)
      assert.equal(Result.getOrThrow(G.print(grammar, [1, 2], { verify: false })), "12")
      const result = G.print(grammar, [1, 2])
      assert.ok(Result.isFailure(result))
      assert.equal(result.failure.issue._tag, "RoundTrip")
      assert.match(result.failure.message, /does not parse back/)
    }))

  it.effect("catches an ambiguous choice that no branch selection fixes", () =>
    Effect.sync(() => {
      for (const options of [undefined, { backtrack: "roundTrip" } as const]) {
        const atom = G.choice([number, symbol], options)
        const r = G.print(atom, { kind: "symbol", value: "42" })
        assert.ok(Result.isFailure(r))
      }
      const r = G.print(G.choice([number, symbol]), { kind: "symbol", value: "42" })
      assert.ok(Result.isFailure(r))
      assert.equal(
        r.failure.message,
        "{\"kind\":\"symbol\",\"value\":\"42\"} prints as \"42\", which reads back as {\"kind\":\"number\",\"value\":42}",
      )
    }))

  it.effect("succeeds when the round trip holds", () =>
    Effect.sync(() => {
      const atom = G.choice([number, symbol])
      assert.equal(Result.getOrThrow(G.print(atom, { kind: "number", value: 42 })), "42")
    }))

  it.effect("verify: false skips the verification parse", () =>
    Effect.sync(() => {
      let decodes = 0
      const counted = G.integer.pipe(
        G.transform({
          to: Schema.Int,
          decode: (value) => {
            decodes++
            return value
          },
          encode: (value) => value,
        }),
      )
      assert.equal(Result.getOrThrow(G.print(counted, 7, { verify: false })), "7")
      assert.equal(decodes, 0)
      assert.equal(Result.getOrThrow(G.print(counted, 7)), "7")
      assert.equal(decodes, 1)
      assert.equal(Result.getOrThrow(G.print(counted, 8, { verify: true })), "8")
      assert.equal(decodes, 2)
    }))

  it.effect("codec verify: false skips the check when encoding", () =>
    Effect.gen(function*() {
      const rounded = G.integer.pipe(
        G.transform({ to: Schema.Finite, decode: (value) => value, encode: Math.floor }),
      )
      assert.ok(Result.isFailure(yield* Effect.result(Schema.encodeUnknownEffect(G.codec(rounded))(1.5))))
      assert.equal(yield* Schema.encodeUnknownEffect(G.codec(rounded, { verify: false }))(1.5), "1")
      assert.equal(yield* Schema.encodeUnknownEffect(G.codec(rounded, Schema.Finite, { verify: false }))(1.5), "1")
    }))
})

const tagged = (tag: string, key: string) =>
  G.gen(function*() {
    const value = yield* G.regex(/[a-z]+/, "word").pipe(G.prefix(tag))
    return { kind: key, value }
  })

describe("choice prints by a constant tag field", () => {
  const plainBranch = G.gen(function*() {
    const value = yield* word
    return { kind: "plain" as const, value }
  })
  const hashedBranch = G.gen(function*() {
    yield* G.literal("#")
    const value = yield* word
    return { kind: "hashed" as const, value }
  })
  const g = G.choice([plainBranch, hashedBranch])

  it.effect("prints the branch the tag names, even when an earlier branch would print it", () =>
    Effect.sync(() => {
      assert.equal(printOk(g, { kind: "hashed", value: "x" }), "#x")
      assertRoundTrip(g, { kind: "hashed", value: "x" })
      assertRoundTrip(g, { kind: "plain", value: "x" })
    }))

  it.effect("does not try other branches", () =>
    Effect.sync(() => {
      const touched: Array<string> = []
      const spy = (name: string) =>
        G.filter(word, (value: string) => {
          touched.push(name)
          return value.length > 0
        }, name)
      const first = G.gen(function*() {
        const value = yield* spy("first")
        return { kind: "first" as const, value }
      })
      const second = G.gen(function*() {
        yield* G.literal("#")
        const value = yield* spy("second")
        return { kind: "second" as const, value }
      })
      const grammar = G.choice([first, second])
      assert.equal(
        Result.getOrThrow(G.print(grammar, { kind: "second" as const, value: "x" }, { verify: false })),
        "#x",
      )
      assert.deepEqual(touched, ["second"])
    }))

  it.effect("parses in branch order", () =>
    Effect.sync(() => {
      assert.deepEqual(parseOk(g, "#abc"), { kind: "hashed", value: "abc" })
      assert.deepEqual(parseOk(g, "abc"), { kind: "plain", value: "abc" })
    }))

  it.effect("reads the constant through struct, as, filter, label, and surrounding", () =>
    Effect.sync(() => {
      const a = G.struct({ kind: G.literal("a").pipe(G.as("a" as const)), v: word })
      const b = G.struct({ kind: G.literal("b").pipe(G.as("b" as const)), v: word }).pipe(
        G.filter(() => true, "any"),
        G.label("b"),
        G.between("[", "]"),
      )
      const grammar = G.choice([a, b])
      assert.equal(printOk(grammar, { kind: "b", v: "x" }), "[bx]")
      assert.equal(printOk(grammar, { kind: "a", v: "x" }), "ax")
    }))

  it.effect("rejects a value without the tag or with an unknown tag", () =>
    Effect.sync(() => {
      // SAFETY: deliberately ill-typed values exercise the runtime checks.
      const missing = G.print(g, { value: "x" } as never)
      assert.ok(Result.isFailure(missing))
      assert.equal(missing.failure.message, "expected an object with a kind field, got {\"value\":\"x\"}")
      // SAFETY: deliberately ill-typed values exercise the runtime checks.
      const unknown = G.print(g, { kind: "other", value: "x" } as never)
      assert.ok(Result.isFailure(unknown))
      assert.equal(unknown.failure.message, "expected kind to be one of \"plain\", \"hashed\", got \"other\"")
    }))

  it.effect("accepts integer and numeric-looking keys", () =>
    Effect.sync(() => {
      const struct = <const K extends string | number>(key: K, text: string) =>
        G.struct({ kind: G.literal(text).pipe(G.as(key)), n: G.integer.pipe(G.prefix(":")) })
      const keyed = G.choice([struct(1, "x"), struct("01", "y"), struct("-1", "z")])
      assertRoundTrip(keyed, { kind: 1, n: 5 })
      assertRoundTrip(keyed, { kind: "01", n: 5 })
      assertRoundTrip(keyed, { kind: "-1", n: 5 })
    }))

  it.effect("ignores fields that are not distinct constants in every branch", () =>
    Effect.sync(() => {
      const same = G.choice([
        G.struct({ kind: G.literal("a").pipe(G.as("same" as const)), v: word }),
        G.struct({ kind: G.literal("b").pipe(G.as("same" as const)), v: word }),
      ])
      // No tag, so the first branch that prints wins and verification catches the mismatch.
      assert.equal(printOk(same, { kind: "same", v: "x" }), "ax")
      const partial = G.choice([
        G.struct({ kind: G.literal("a").pipe(G.as("a" as const)), v: word }),
        G.struct({ v: word }),
      ])
      assert.equal(Result.getOrThrow(G.print(partial, { v: "x" }, { verify: false })), "x")
    }))

  it.effect("picks the first field that every branch fixes to a distinct constant", () =>
    Effect.sync(() => {
      const make = <const Kind extends string>(kind: Kind) =>
        G.struct({
          family: G.literal("").pipe(G.as("f" as const)),
          kind: G.literal(kind).pipe(G.as(kind)),
        })
      const grammar = G.choice([make("a"), make("b")])
      assert.equal(printOk(grammar, { family: "f", kind: "b" }), "b")
    }))

  it.effect("backtrack roundTrip turns detection off", () =>
    Effect.sync(() => {
      const touched: Array<string> = []
      const digits = G.regex(/\d+/, "digits")
      const spy = G.filter(digits, (value: string) => {
        touched.push(value)
        return true
      }, "spy")
      const grammar = G.choice([
        G.struct({ v: spy, kind: G.literal("a").pipe(G.as("a" as const)) }),
        G.struct({ v: digits, kind: G.literal("b").pipe(G.as("b" as const)) }),
      ], { backtrack: "roundTrip" })
      assert.equal(printOk(grammar, { v: "1", kind: "b" }), "1b")
      assert.ok(touched.length > 0)
    }))
})

describe("choice by names the tag field", () => {
  const plainBranch = tagged("", "plain")
  const hashedBranch = tagged("#", "hashed")

  it.effect("reads suspended branches when first used", () =>
    Effect.sync(() => {
      let resolved = 0
      const lazy = (branch: typeof plainBranch) =>
        G.suspend(() => {
          resolved++
          return branch
        })
      const grammar = G.choice([lazy(plainBranch), lazy(hashedBranch)], { by: "kind" })
      assert.equal(resolved, 0)
      assert.equal(printOk(grammar, { kind: "hashed", value: "x" }), "#x")
      assertRoundTrip(grammar, { kind: "plain", value: "x" })
    }))

  it.effect("reads through transform and via to the inner layout", () =>
    Effect.sync(() => {
      const wrapped = hashedBranch.pipe(
        G.transform({ to: anything<{ kind: string; value: string }>(), decode: (v) => v, encode: (v) => v }),
      )
      const grammar = G.choice([plainBranch, wrapped], { by: "kind" })
      assert.equal(printOk(grammar, { kind: "hashed", value: "x" }), "#x")
    }))

  it.effect("throws when a visible branch has no constant for the field", () =>
    Effect.sync(() => {
      assert.throws(
        () => G.choice([plain, hashed], { by: "kind" }),
        /choice: by "kind" cannot read a constant kind field from branch 1 \(transform\)/,
      )
      assert.throws(
        () => G.choice([plainBranch, G.integer], { by: "kind" }),
        /branch 2 \(\/-\?\\d\+\/\)|branch 2/,
      )
    }))

  it.effect("throws on duplicate tag values", () =>
    Effect.sync(() => {
      assert.throws(() => G.choice([plainBranch, plainBranch], { by: "kind" }), /choice: duplicate kind value plain/)
    }))

  it.effect("fails at print when a suspended branch has no constant", () =>
    Effect.sync(() => {
      const grammar = G.choice([G.suspend(() => plainBranch), G.suspend(() => G.integer)], { by: "kind" })
      const r = G.print(grammar, { kind: "plain", value: "x" })
      assert.ok(Result.isFailure(r))
      assert.match(r.failure.message, /by "kind" cannot read a constant kind field from branch 2/)
    }))
})

describe("match key identity", () => {
  it.effect("selects by object key, including for a numeric selector", () =>
    Effect.sync(() => {
      const selector = G.choice([
        G.literal("n:").pipe(G.as(1)),
        G.literal("m:").pipe(G.as(2)),
      ])
      const grammar = G.gen(function*() {
        const kind = yield* selector
        const value = yield* G.match(kind, {
          1: G.literal("one").pipe(G.as(10)),
          2: G.literal("two").pipe(G.as(20)),
        })
        return { kind, value }
      })

      assert.deepEqual(parseOk(grammar, "n:one"), { kind: 1, value: 10 })
      assert.deepEqual(parseOk(grammar, "m:two"), { kind: 2, value: 20 })
      assert.equal(printOk(grammar, { kind: 1, value: 10 }), "n:one")
      assert.equal(printOk(grammar, { kind: 2, value: 20 }), "m:two")
    }))

  it.effect("selects by string key and rejects an empty map", () =>
    Effect.sync(() => {
      const grammar = G.gen(function*() {
        const kind = yield* G.literals("text", "bits")
        yield* G.literal(":")
        const value = yield* G.match(kind, { text: word, bits: G.regex(/[01]+/, "bits") })
        return { kind, value }
      })
      assert.deepEqual(parseOk(grammar, "bits:101"), { kind: "bits", value: "101" })
      assert.equal(printOk(grammar, { kind: "text", value: "abc" }), "text:abc")
      assert.throws(
        () =>
          G.gen(function*() {
            const kind = yield* G.literals("a")
            // SAFETY: the empty map is rejected at runtime.
            const value = yield* G.match(kind, {} as never)
            return { kind, value }
          }),
        /match: at least one case is required/,
      )
    }))
})
