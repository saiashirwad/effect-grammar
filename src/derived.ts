import { Equal, Function, Result, Schema } from "effect"

import {
  as,
  choice,
  countExpr,
  dispatch,
  empty,
  gen,
  literal,
  regex,
  repeat,
  suffix,
  toGrammar,
  transform,
  transformNode,
  trivia,
} from "./combinators.ts"
import {
  type AnyGrammar,
  type Domain,
  type DomainOf,
  domainOf,
  type Grammar,
  make,
  type MatchKey,
  type Ref,
  type Type,
  type Value,
} from "./core.ts"
import { constantSchema } from "./internal/derive.ts"
import { sequence } from "./internal/generator.ts"

type Entries = ReadonlyArray<readonly [MatchKey, AnyGrammar]>

type TaggedValue<Tag extends string, E extends Entries> = {
  readonly [I in keyof E]: E[I] extends readonly [infer K extends MatchKey, infer G]
    ? Readonly<Record<Tag, K>> & { readonly value: Type<G> }
    : never
}[number]

export function taggedChoice<const Tag extends string, const E extends Entries>(
  tag: Tag extends "value" ? never : Tag,
  entries: E,
): Grammar<TaggedValue<Tag, E>, DomainOf<E[number][1]>>
export function taggedChoice<Tag extends string>(tag: Tag, entries: Entries): AnyGrammar {
  if (tag === "value") throw new RangeError("taggedChoice: tag name \"value\" is reserved")
  type Branch = Readonly<Record<Tag, MatchKey>> & { readonly value: Value }
  // Each branch is the layout { [tag]: key, value }, so printing checks the key and binds the value.
  const branches = entries.map(([key, grammar]) => {
    const branch = sequence<Branch, Domain>("taggedChoice", { _tag: "ScopeId" }, [grammar], {
      _tag: "Object",
      fields: [[tag, { _tag: "Const", value: key }], ["value", { _tag: "Slot", slot: 0 }]],
    })
    return [key, branch] as const
  })
  return dispatch(tag, branches)
}

export const literals = <const Values extends readonly [string, ...Array<string>]>(
  ...values: Values
): Grammar<Values[number]> => {
  const longestFirst = values.toSorted((left, right) => right.length - left.length)
  // SAFETY: `values` is non-empty, so the sorted branches are too.
  // Each branch prints only its own constant, so a round-trip print check would be pure cost.
  return choice(longestFirst.map((value) => as(literal(value), value)) as [Grammar<Values[number]>], {
    print: "first",
  })
}

// The branches print only true and only false respectively, so a round-trip print check would be pure cost.
export const flag = <T extends Grammar<void, Domain> | string>(value: T) =>
  choice([as(toGrammar(value), true), as(empty, false)], { print: "first" })

const isDefined = Schema.makeFilter((input: Value) => input !== undefined, { expected: "a defined value" })

export const defaulted: {
  <A>(value: A): <D extends Domain>(inner: Grammar<A | undefined, D>) => Grammar<A, D>
  <A, D extends Domain>(inner: Grammar<A | undefined, D>, value: A): Grammar<A, D>
} = Function.dual(
  2,
  <A, D extends Domain>(inner: Grammar<A | undefined, D>, value: A): Grammar<A, D> =>
    transformNode(
      inner,
      (input) => Result.succeed(input === undefined ? value : input),
      (input) => Result.succeed(Equal.equals(input, value) ? undefined : input),
      (derive) => ({
        _tag: "Union",
        members: [
          { _tag: "Check", inner: derive(inner), check: () => isDefined },
          { _tag: "Schema", schema: constantSchema(value) },
        ],
      }),
    ),
)

type Body<D extends Domain> = [D] extends ["bytes"] ? Uint8Array : string

/** Reads a length, then that many characters in text or bytes in binary. */
export function lengthPrefixed<D extends Domain>(length: Grammar<number, D>): Grammar<Body<D>, D>
export function lengthPrefixed(length: Grammar<number, Domain>): AnyGrammar {
  type Packed = string | Uint8Array
  // SAFETY: the schema matches the body the length grammar's domain produces.
  const to = (domainOf(length) === "bytes" ? Schema.Uint8Array : Schema.String) as Schema.Schema<Packed>
  return gen(function*() {
    const size = yield* length
    // The take is neutral: the length grammar's domain decides between characters and bytes.
    const take = make<Packed, Domain>({ _tag: "Take", count: countExpr(size, "lengthPrefixed"), domain: undefined })
    // SAFETY: a body has a length, so it is not void and yielding it binds a Ref<Packed>.
    const body = (yield* take) as Ref<Packed>
    return { size, body }
  }).pipe(
    transform({
      to,
      decode: ({ body }) => body,
      encode: (body: Packed) => ({ size: body.length, body }),
    }),
  )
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
    transformNode(
      gen(function*() {
        const size = yield* count
        const items = yield* repeat(item, size)
        return { size, items }
      }),
      ({ items }) => Result.succeed(items),
      (items: ReadonlyArray<A>) => Result.succeed({ size: items.length, items }),
      (derive) => ({ _tag: "Array", item: derive(item) }),
    ),
)

export const lexeme = suffix(trivia)

export const symbol = (value: string): Grammar<void> => lexeme(literal(value))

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
