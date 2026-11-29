import assert from "node:assert/strict"

import { Effect, Result, Schema, SchemaIssue, SchemaTransformation } from "effect"

import * as Grammar from "../src/index.ts"

export const parseOk = <A>(grammar: Grammar.Grammar<A>, input: string): A => {
  const r = Grammar.parse(grammar, input)
  if (Result.isFailure(r)) assert.fail(`expected parse success, got ${r.failure.message}`)
  return r.success
}

export const parseFail = <A>(grammar: Grammar.Grammar<A>, input: string): Grammar.ParseError => {
  const r = Grammar.parse(grammar, input)
  if (Result.isSuccess(r)) {
    assert.fail(`expected parse failure, got ${JSON.stringify(r.success)}`)
  }
  return r.failure
}

export const printOk = <A>(grammar: Grammar.Grammar<A>, value: NoInfer<A>): string => {
  const r = Grammar.print(grammar, value)
  if (Result.isFailure(r)) assert.fail(`expected print success, got ${r.failure.message}`)
  return r.success
}

export const printFail = <A>(grammar: Grammar.Grammar<A>, value: NoInfer<A>): Grammar.PrintError => {
  const r = Grammar.print(grammar, value)
  if (Result.isSuccess(r)) {
    assert.fail(`expected print failure, got ${JSON.stringify(r.success)}`)
  }
  return r.failure
}

export { assertPrintParse as assertRoundTrip } from "../src/testing.ts"

/** A schema that accepts every value, typed as A. */
export const anything = <A>(): Schema.declare<A> => Schema.declare((_input): _input is A => true)

// The tests below print values the grammars did not produce, so these schemas accept any value.
export const word = Grammar.regex(/[a-z]+/, "word")
export const plain = word.pipe(
  Grammar.transform({
    to: anything<{ readonly kind: "plain"; readonly value: string }>(),
    decode: (value) => ({ kind: "plain" as const, value }),
    encode: (v) => v.value,
  }),
)
export const hashed = word.pipe(
  Grammar.prefix("#"),
  Grammar.transform({
    to: anything<{ readonly kind: "hashed"; readonly value: string }>(),
    decode: (value) => ({ kind: "hashed" as const, value }),
    encode: (v) => v.value,
  }),
)
export const wrong = { kind: "hashed", value: "x" } as const

export const number = Grammar.regex(/\d+/, "number").pipe(
  Grammar.transform({
    to: anything<{ readonly kind: "number"; readonly value: number }>(),
    decode: (raw) => ({ kind: "number" as const, value: Number(raw) }),
    encode: (n) => String(n.value),
  }),
)
export const symbol = Grammar.regex(/[^\s()]+/, "symbol").pipe(
  Grammar.transform({
    to: anything<{ readonly kind: "symbol"; readonly value: string }>(),
    decode: (value) => ({ kind: "symbol" as const, value }),
    encode: (s) => s.value,
  }),
)

const rejection = <A>(message: string | undefined) => (value: A) =>
  message === undefined ? Effect.succeed(value) : Effect.fail(new SchemaIssue.InvalidValue({ message }))

/** A schema that passes values through, rejecting decode or encode with the given message. */
export const rejecting = <A>(options: { readonly decode?: string; readonly encode?: string }): Schema.Codec<A, A> =>
  anything<A>().pipe(
    Schema.decodeTo(
      anything<A>(),
      SchemaTransformation.transformOrFail({
        decode: rejection<A>(options.decode),
        encode: rejection<A>(options.encode),
      }),
    ),
  )
