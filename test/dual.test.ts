import { describe, expect, it } from "@effect/vitest"
import { Result, Schema } from "effect"

import * as G from "../src/index.ts"

const out = (grammar: G.Grammar<any>, text: string) => G.parse(grammar, text)

describe("dual combinators", () => {
  const cases: ReadonlyArray<readonly [string, G.Grammar<any>, G.Grammar<any>, string]> = [
    ["many", G.integer.pipe(G.many()), G.many(G.integer), ""],
    ["many options", G.regex(/\d/, "d").pipe(G.many({ min: 1 })), G.many(G.regex(/\d/, "d"), { min: 1 }), "123"],
    ["sepBy", G.integer.pipe(G.sepBy(",")), G.sepBy(G.integer, ","), "1,2,3"],
    [
      "sepBy options",
      G.regex(/\d/, "d").pipe(G.sepBy(G.literal(","), { min: 2 })),
      G.sepBy(G.regex(/\d/, "d"), G.literal(","), { min: 2 }),
      "1,2",
    ],
    ["repeat", G.regex(/\d/, "d").pipe(G.repeat(2)), G.repeat(G.regex(/\d/, "d"), 2), "12"],
    [
      "filter",
      G.integer.pipe(G.filter((n: number) => n > 0, "positive")),
      G.filter(G.integer, (n) => n > 0, "positive"),
      "-1",
    ],
    ["as", G.literal("x").pipe(G.as(1)), G.as(G.literal("x"), 1), "x"],
    ["between", G.integer.pipe(G.between("(", ")")), G.between(G.integer, "(", ")"), "(4)"],
    ["prefix", G.integer.pipe(G.prefix("#")), G.prefix(G.integer, "#"), "#4"],
    ["suffix", G.integer.pipe(G.suffix(";")), G.suffix(G.integer, ";"), "4;"],
    ["label", G.integer.pipe(G.label("n")), G.label(G.integer, "n"), "x"],
    [
      "transform",
      G.integer.pipe(G.transform({ to: Schema.String, decode: String, encode: Number })),
      G.transform(G.integer, { to: Schema.String, decode: String, encode: Number }),
      "5",
    ],
  ]
  for (const [name, last, first, text] of cases) {
    it(`${name}: both forms behave identically`, () => {
      expect(out(first, text)).toEqual(out(last, text))
    })
  }

  it("optional: every form behaves identically", () => {
    const forms = [
      [G.optional(G.integer), G.integer.pipe(G.optional())],
      [
        G.optional(G.integer, { default: 443 }),
        G.integer.pipe(G.optional({ default: 443 })),
        G.optional({ default: 443 })(G.integer),
      ],
    ] as const
    for (const group of forms) {
      for (const text of ["", "7"]) {
        const [first, ...rest] = group.map((g) => out(g, text))
        for (const other of rest) expect(other).toEqual(first)
      }
    }
    expect(out(G.integer.pipe(G.optional({ default: 443 })), "")).toEqual(Result.succeed(443))
    expect(G.print(G.integer.pipe(G.optional({ default: 443 })), 443)).toEqual(Result.succeed(""))
  })

  it("many() rejects invalid options in both forms", () => {
    expect(() => G.many(G.integer, { min: -1 })).toThrow(RangeError)
    expect(() => G.integer.pipe(G.many({ min: -1 }))).toThrow(RangeError)
  })

  it("prints identically", () => {
    expect(G.print(G.sepBy(G.integer, ","), [1, 2])).toEqual(G.print(G.integer.pipe(G.sepBy(",")), [1, 2]))
  })

  describe("via with a check", () => {
    const port = G.integer.pipe(G.via(Schema.isBetween({ minimum: 1, maximum: 65535 })))
    const dataFirst = G.via(G.integer, Schema.isBetween({ minimum: 1, maximum: 65535 }))

    it("accepts in range and rejects out of range in parse, print and codec", () => {
      for (const grammar of [port, dataFirst]) {
        expect(out(grammar, "80")).toEqual(Result.succeed(80))
        const parsed = out(grammar, "70000")
        expect(Result.isFailure(parsed) && String(parsed.failure.message ?? parsed.failure)).toContain("65535")
        const printed = G.print(grammar, 70000)
        expect(Result.isFailure(printed)).toBe(true)
        expect(JSON.stringify(Result.isFailure(printed) ? printed.failure : "")).toContain("65535")
        const codec = G.codec(grammar)
        expect(() => Schema.decodeSync(codec)("70000")).toThrow(/65535/)
        expect(() => Schema.encodeSync(codec)(70000)).toThrow(/65535/)
        expect(Schema.decodeSync(codec)("80")).toBe(80)
      }
    })
  })
})
