import assert from "node:assert/strict"

import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"

import * as G from "../src/index.ts"
import { parseFail, parseOk, printFail, printOk } from "./helpers.ts"

// The count sits two fields before the items, so no length prefix can own it.
const counted = G.gen(function*() {
  const count = yield* G.integer.pipe(G.suffix(":"))
  const flag = yield* G.regex(/[a-z]/, "flag").pipe(G.suffix(":"))
  const items = yield* G.regex(/[0-9]/, "digit").pipe(G.repeat(count))
  yield* G.derive(count, items, (all) => all.length)
  return { flag, items }
})

describe("ref property access", () => {
  it.effect("projects fields, nested fields, and tuple indexes", () =>
    Effect.sync(() => {
      const pair = G.gen(function*() {
        const outer = yield* G.struct({
          inner: G.struct({ size: G.integer.pipe(G.suffix(":")) }),
          tail: G.tuple(G.integer.pipe(G.suffix(":"))),
        })
        const body = yield* G.take(outer.inner.size)
        const rest = yield* G.regex(/[a-z]/).pipe(G.repeat(outer.tail[0]))
        return { outer, body, rest }
      })
      assert.deepEqual(parseOk(pair, "2:1:abc"), {
        outer: { inner: { size: 2 }, tail: [1] },
        body: "ab",
        rest: ["c"],
      })
    }))

  /* eslint-disable unicorn/no-thenable -- Reserved field names are the behavior under test. */
  it.effect("projects fields named then, toJSON, and length", () =>
    Effect.sync(() => {
      const grammar = G.gen(function*() {
        const header = yield* G.literal("h").pipe(G.as({ then: "number" as const, toJSON: 1, length: 2 }))
        const value = yield* G.match(header.then, [["number", G.integer]] as const)
        const tail = yield* G.take(header.length)
        return { header, value, tail }
      })
      assert.deepEqual(parseOk(grammar, "h7ab").tail, "ab")
    }))

  /* eslint-enable unicorn/no-thenable */

  it.effect("rejects arithmetic, interpolation, spread, and enumeration", () =>
    Effect.sync(() => {
      G.gen(function*() {
        const header = yield* G.struct({ size: G.integer })
        // @ts-expect-error deliberately add a ref
        assert.throws(() => header.size + 1, /no value until parse or print time/)
        // oxlint-disable-next-line typescript/no-base-to-string, typescript/restrict-template-expressions -- Deliberately exercise coercion rejection.
        assert.throws(() => `${header.size}`, /no value until parse or print time/)
        // oxlint-disable-next-line typescript/no-base-to-string, typescript/restrict-template-expressions -- Deliberately exercise coercion rejection.
        assert.throws(() => `${header}`, /no value until parse or print time/)
        // oxlint-disable-next-line typescript/no-misused-spread -- Deliberately exercise runtime rejection.
        assert.throws(() => ({ ...header }), /cannot be spread or enumerated/)
        assert.throws(() => Object.keys(header), /cannot be spread or enumerated/)
        return header
      })
    }))

  it.effect("rejects reading a field after the gen is built", () =>
    Effect.sync(() => {
      let escaped: G.Ref<{ readonly size: number }> | undefined
      G.gen(function*() {
        const header = yield* G.struct({ size: G.integer })
        escaped = header
        return header
      })
      assert.throws(() => escaped?.size, /out of scope/)
    }))
})

describe("derive", () => {
  it.effect("computes a non-adjacent count when printing", () =>
    Effect.sync(() => {
      assert.deepEqual(parseOk(counted, "2:x:12"), { flag: "x", items: ["1", "2"] })
      assert.equal(printOk(counted, { flag: "x", items: ["1", "2", "3"] }), "3:x:123")
      const value: G.Type<typeof counted> = { flag: "y", items: [] }
      assert.equal(printOk(counted, value), "0:y:")
    }))

  it.effect("rejects an inconsistent count when parsing", () =>
    Effect.sync(() => {
      const checked = G.gen(function*() {
        const count = yield* G.integer.pipe(G.suffix(":"))
        const items = yield* G.regex(/[0-9]/).pipe(G.many(), G.suffix(":"))
        yield* G.derive(count, items, (all) => all.length)
        return items
      })
      assert.deepEqual(parseOk(checked, "2:12:"), ["1", "2"])
      assert.match(parseFail(checked, "3:12:").message, /step 1 \(.*\) to equal its derived value 2, got 3/)
    }))

  it.effect("derives from a projected ref", () =>
    Effect.sync(() => {
      const grammar = G.gen(function*() {
        const size = yield* G.integer.pipe(G.suffix(":"))
        const body = yield* G.struct({ text: G.take(size) })
        yield* G.derive(size, body.text, (text) => text.length)
        return body
      })
      assert.equal(printOk(grammar, { text: "abc" }), "3:abc")
    }))

  it.effect("checks a target the return also holds", () =>
    Effect.sync(() => {
      const grammar = G.gen(function*() {
        const count = yield* G.integer.pipe(G.suffix(":"))
        const items = yield* G.regex(/[0-9]/).pipe(G.repeat(count))
        yield* G.derive(count, items, (all) => all.length)
        return { count, items }
      })
      assert.equal(printOk(grammar, { count: 2, items: ["1", "2"] }), "2:12")
      assert.match(printFail(grammar, { count: 3, items: ["1", "2"] }).message, /^\.count: expected .* derived value 2/)
    }))

  it.effect("rejects an underived omitted target and unreadable sources", () =>
    Effect.sync(() => {
      assert.throws(
        () =>
          G.gen(function*() {
            const count = yield* G.integer
            const items = yield* G.regex(/[0-9]/).pipe(G.repeat(count))
            return items
          }),
        /not returned/,
      )
      assert.throws(
        () =>
          G.gen(function*() {
            const count = yield* G.integer
            const items = yield* G.regex(/[0-9]/).pipe(G.repeat(count))
            yield* G.derive(count, items, (all) => all.length)
          }),
        /which the gen does not return/,
      )
      assert.throws(
        () =>
          G.gen(function*() {
            const header = yield* G.struct({ count: G.integer })
            const items = yield* G.regex(/[0-9]/).pipe(G.repeat(header.count))
            yield* G.derive(header.count, items, (all) => all.length)
            return items
          }),
        /whole step/,
      )
      assert.throws(
        () =>
          G.gen(function*() {
            const count = yield* G.integer
            yield* G.derive(count, count, (n) => n)
            return count
          }),
        /derived from itself/,
      )
    }))

  it.effect("leaves derived fields out of the codec type", () =>
    Effect.gen(function*() {
      const codec = G.codec(counted)
      assert.deepEqual(yield* Schema.decodeEffect(codec)("2:x:12"), { flag: "x", items: ["1", "2"] })
      assert.equal(yield* Schema.encodeUnknownEffect(codec)({ flag: "x", items: ["1"] }), "1:x:1")
      const value: Schema.Schema.Type<typeof codec> = { flag: "x", items: [] }
      assert.deepEqual(Object.keys(value), ["flag", "items"])
    }))

  it.effect("keeps lengthPrefixed and countPrefixed as derive compositions", () =>
    Effect.sync(() => {
      const bytes = G.lengthPrefixed(G.integer.pipe(G.suffix(":")))
      assert.equal(printOk(bytes, "abc"), "3:abc")
      const list = G.countPrefixed(G.regex(/[a-z]/), G.integer.pipe(G.suffix(":")))
      assert.equal(printOk(list, ["a", "b"]), "2:ab")
      assert.deepEqual(parseOk(list, "2:ab"), ["a", "b"])
    }))
})
