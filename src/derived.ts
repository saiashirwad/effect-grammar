import { Function, Schema } from "effect"

import {
  as,
  choice,
  countExpr,
  derive,
  empty,
  gen,
  literal,
  regex,
  repeat,
  toGrammar,
  transform,
} from "./combinators.ts"
import { type AnyGrammar, type Domain, type Grammar, make, type Ref } from "./core.ts"

export const literals = <const Values extends readonly [string, ...Array<string>]>(
  ...values: Values
): Grammar<Values[number]> => {
  const longestFirst = values.toSorted((left, right) => right.length - left.length)
  // SAFETY: `values` is non-empty, so the sorted branches are too.
  return choice(longestFirst.map((value) => as(literal(value), value)) as [Grammar<Values[number]>])
}

export const flag = <T extends Grammar<void, Domain> | string>(value: T) =>
  choice([as(toGrammar(value), true), as(empty, false)])

type Body<D extends Domain> = [D] extends ["bytes"] ? Uint8Array : string

/** Reads a length, then that many characters in text or bytes in binary. */
export function lengthPrefixed<D extends Domain>(length: Grammar<number, D>): Grammar<Body<D>, D>
export function lengthPrefixed(length: Grammar<number, Domain>): AnyGrammar {
  return gen(function*() {
    const size = yield* length
    // The take is neutral: the length grammar's domain decides between characters and bytes.
    const take = make<string | Uint8Array, Domain>({
      _tag: "Take",
      count: countExpr(size, "lengthPrefixed"),
      domain: undefined,
    })
    // SAFETY: a body has a length, so it is not void and yielding it binds a Ref.
    const body = (yield* take) as Ref<string | Uint8Array>
    yield* derive(size, body, (packed) => packed.length)
    return body
  })
}

export const countPrefixed: {
  <C extends Domain>(
    count: Grammar<number, C>,
  ): <A, D extends Domain>(item: Grammar<A, D>) => Grammar<ReadonlyArray<A>, C | D>
  <A, D extends Domain, C extends Domain>(
    item: Grammar<A, D>,
    count: Grammar<number, C>,
  ): Grammar<ReadonlyArray<A>, C | D>
} = Function.dual(
  2,
  <A, D extends Domain, C extends Domain>(
    item: Grammar<A, D>,
    count: Grammar<number, C>,
  ): Grammar<ReadonlyArray<A>, C | D> =>
    gen(function*() {
      const size = yield* count
      const items = yield* repeat(item, size)
      yield* derive(size, items, (all) => all.length)
      return items
    }),
)

export const integer = regex(/-?\d+/, "integer").pipe(
  transform({
    to: Schema.Int,
    decode: (text) => {
      const value = Number(text)
      return Object.is(value, -0) ? 0 : value
    },
    encode: String,
  }),
)
