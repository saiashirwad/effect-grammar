import { Schema } from "effect"

import * as Grammar from "../../src/index.ts"

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue }

const trivia = Grammar.whitespace()
const symbol = (value: string) => Grammar.literal(value).pipe(Grammar.lexeme(trivia))

const jsonNull = symbol("null").pipe(Grammar.as(null))

// Each branch prints only its own constant, so the round-trip check is unnecessary.
const jsonBool = Grammar.choice([
  symbol("true").pipe(Grammar.as(true)),
  symbol("false").pipe(Grammar.as(false)),
])

const jsonNumber = Grammar.lexeme(Grammar.regex(/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"), trivia).pipe(
  Grammar.transform({ to: Schema.Finite, decode: Number, encode: String }),
)

export const jsonString = Grammar.lexeme(
  // eslint-disable-next-line no-control-regex -- JSON strings must reject C0 controls.
  Grammar.regex(/"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/, "string"),
  trivia,
).pipe(Grammar.via(Schema.fromJsonString(Schema.String)))

// Every branch starts with a distinct character (n, t/f, digit/-, ", [, {), so no output can read
// back through another branch; the per-branch round-trip check would be pure, quadratic-in-depth cost.
export const jsonValue: Grammar.Grammar<JsonValue> = Grammar.suspend(
  () => Grammar.choice([jsonNull, jsonBool, jsonNumber, jsonString, jsonArray, jsonObject]),
  "value",
)

const jsonArray = jsonValue.pipe(
  Grammar.sepBy(symbol(",")),
  Grammar.between(symbol("["), symbol("]")),
)

const member = Grammar.gen(function*() {
  const key = yield* jsonString
  yield* symbol(":")
  const value = yield* jsonValue
  return { key, value }
})

const jsonObject = member.pipe(
  Grammar.sepBy(symbol(",")),
  Grammar.between(symbol("{"), symbol("}")),
  Grammar.transform({
    to: Schema.JsonObject,
    decode: (members): { readonly [key: string]: JsonValue } =>
      Object.fromEntries(members.map(({ key, value }) => [key, value])),
    encode: (object) => Object.entries(object).map(([key, value]) => ({ key, value })),
  }),
)
