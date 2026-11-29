import { Equal, Function, Predicate, Result, Schema, type SchemaAST, SchemaIssue, SchemaParser } from "effect"

import {
  type AnyGrammar,
  type ChoicePrint,
  type Domain,
  type DomainOf,
  type Expr,
  type Grammar,
  isCount,
  isGrammar,
  make,
  nodeOf,
  type OutputSchema,
  type Ref,
  type ScopeId,
  type Type,
  type Value,
} from "./core.ts"
import { constantSchema } from "./internal/derive.ts"
import { assertInScope, sequence } from "./internal/generator.ts"
import { detectTag, forcedTag } from "./internal/tag.ts"

export { derive, gen } from "./internal/generator.ts"

export const literal = (value: string): Grammar<void> => make({ _tag: "Literal", value, domain: "text" })

export const empty = make<void, never>({ _tag: "Literal", value: "", domain: undefined })

type Delimiter = Grammar<void, Domain> | string
type DelimiterDomain<T> = T extends string ? "text" : DomainOf<T>

export const toGrammar = <T extends Delimiter>(value: T): Grammar<void, DelimiterDomain<T>> =>
  make(Predicate.isString(value) ? { _tag: "Literal", value, domain: "text" } : nodeOf(value))

export const label: {
  (name: string): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<A, D>
  <A, D extends Domain>(inner: Grammar<A, D>, name: string): Grammar<A, D>
} = Function.dual(
  2,
  <A, D extends Domain>(inner: Grammar<A, D>, name: string): Grammar<A, D> => make({ _tag: "Label", inner, name }),
)

export const regex = (expression: RegExp, name?: string): Grammar<string> => {
  const grammar = make<string>({
    _tag: "Regex",
    source: expression.source,
    flags: expression.flags.replace(/[gy]/g, ""),
    domain: "text",
  })
  return name === undefined ? grammar : label(grammar, name)
}

export const countExpr = (count: Ref<number> | number, where: string): Expr => {
  if (!Predicate.isNumber(count)) return assertInScope(count, where)
  if (!isCount(count)) throw new RangeError(`${where}: count must be a non-negative safe integer`)
  return { _tag: "Const", value: count }
}

export const take = (count: Ref<number> | number): Grammar<string> =>
  make({ _tag: "Take", count: countExpr(count, "take"), domain: "text" })

export const seq = <const Parts extends ReadonlyArray<Delimiter>>(
  ...parts: Parts
): Grammar<void, DelimiterDomain<Parts[number]>> =>
  sequence("seq", { _tag: "ScopeId" }, parts.map(toGrammar), { _tag: "Const", value: undefined })

type StructValue<Fields extends Readonly<Record<string, AnyGrammar>>> = {
  readonly [K in keyof Fields]: Type<Fields[K]>
}

export const struct = <const Fields extends Readonly<Record<string, AnyGrammar>>>(
  fields: Fields,
): Grammar<StructValue<Fields>, DomainOf<Fields[keyof Fields]>> => {
  const scope: ScopeId = { _tag: "ScopeId" }
  const entries = Object.entries(fields)
  return sequence(
    "struct",
    scope,
    entries.map(([, grammar]) => grammar),
    { _tag: "Object", fields: entries.map(([key], slot) => [key, { _tag: "Slot", slot }]) },
  )
}

type TupleValue<Elements extends ReadonlyArray<AnyGrammar>> = {
  readonly [K in keyof Elements]: Type<Elements[K]>
}

export const tuple = <const Elements extends ReadonlyArray<AnyGrammar>>(
  ...elements: Elements
): Grammar<TupleValue<Elements>, DomainOf<Elements[number]>> => {
  const scope: ScopeId = { _tag: "ScopeId" }
  return sequence("tuple", scope, elements, {
    _tag: "Array",
    items: elements.map((_, slot) => ({ _tag: "Slot", slot })),
  })
}

export const as: {
  <const V>(value: V): <D extends Domain>(inner: Grammar<void, D>) => Grammar<V, D>
  <D extends Domain, const V>(inner: Grammar<void, D>, value: V): Grammar<V, D>
} = Function.dual(
  2,
  <D extends Domain, const V>(inner: Grammar<void, D>, value: V): Grammar<V, D> =>
    sequence("as", { _tag: "ScopeId" }, [inner], { _tag: "Const", value }),
)

export const between: {
  <Open extends Delimiter, Close extends Delimiter>(
    open: Open,
    close: Close,
  ): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<A, D | DelimiterDomain<Open> | DelimiterDomain<Close>>
  <A, D extends Domain, Open extends Delimiter, Close extends Delimiter>(
    inner: Grammar<A, D>,
    open: Open,
    close: Close,
  ): Grammar<A, D | DelimiterDomain<Open> | DelimiterDomain<Close>>
} = Function.dual(
  3,
  <A, D extends Domain, Open extends Delimiter, Close extends Delimiter>(
    inner: Grammar<A, D>,
    open: Open,
    close: Close,
  ): Grammar<A, D | DelimiterDomain<Open> | DelimiterDomain<Close>> =>
    make({ _tag: "Surrounded", open: toGrammar(open), inner, close: toGrammar(close) }),
)

export const prefix: {
  <Open extends Delimiter>(
    open: Open,
  ): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<A, D | DelimiterDomain<Open>>
  <A, D extends Domain, Open extends Delimiter>(inner: Grammar<A, D>, open: Open): Grammar<A, D | DelimiterDomain<Open>>
} = Function.dual(2, (inner: Grammar<unknown, Domain>, open: Delimiter) => between(inner, open, empty))

export const suffix: {
  <Close extends Delimiter>(
    close: Close,
  ): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<A, D | DelimiterDomain<Close>>
  <A, D extends Domain, Close extends Delimiter>(
    inner: Grammar<A, D>,
    close: Close,
  ): Grammar<A, D | DelimiterDomain<Close>>
} = Function.dual(2, (inner: Grammar<unknown, Domain>, close: Delimiter) => between(inner, empty, close))

type Options = readonly [AnyGrammar, ...Array<AnyGrammar>]

export interface ChoiceOptions {
  /**
   * Names the field whose constant value tells the branches apart, for branches behind `suspend` or
   * `transform` whose layout is not visible. Printing then picks the branch by that field. Without
   * it, a field that every branch fixes to a distinct constant is detected on its own.
   */
  readonly by?: string
  /**
   * `"roundTrip"` keeps a branch's output only if it reparses through the choice to an equal value.
   * Use it for branches that overlap. By default printing takes the first branch that prints.
   * Detecting a tag is skipped, unless `by` names one.
   */
  readonly backtrack?: "roundTrip"
}

export const choice = <const Grammars extends Options>(
  branches: Grammars,
  options?: ChoiceOptions,
): Grammar<Type<Grammars[number]>, DomainOf<Grammars[number]>> => {
  const print = ((): ChoicePrint => {
    if (options?.by !== undefined) return { _tag: "Tag", tag: options.by, keys: forcedTag(branches, options.by) }
    if (options?.backtrack === "roundTrip") return { _tag: "RoundTrip" }
    const detected = detectTag(branches)
    return detected === undefined ? { _tag: "First" } : { _tag: "Tag", tag: detected.tag, keys: () => detected.keys }
  })()
  return make({ _tag: "Choice", options: branches, print })
}

type MatchOutput<E extends Record<PropertyKey, AnyGrammar>> = Type<E[keyof E]>

export const match = <K extends string | number, const E extends { readonly [P in K]: AnyGrammar }>(
  scrutinee: Ref<K>,
  cases: E,
): Grammar<MatchOutput<E>, DomainOf<E[keyof E]>> => {
  const entries = Object.entries<AnyGrammar>(cases)
  if (entries.length === 0) throw new RangeError("match: at least one case is required")
  return make({
    _tag: "Match",
    scrutinee: assertInScope(scrutinee, "match"),
    cases: entries.map(([key, grammar]) => ({ key, grammar })),
  })
}

export interface OptionalOptions<A> {
  /** Parses an absent value as `default`, and prints `default` as absent. */
  readonly default: A
}

const isDefined = Schema.makeFilter((input: Value) => input !== undefined, { expected: "a defined value" })

const optionalNode = <A, D extends Domain>(
  inner: Grammar<A, D>,
  options: OptionalOptions<A> | undefined,
): Grammar<A | undefined, D> => {
  const absent = make<A | undefined, D>({ _tag: "Optional", inner })
  if (options === undefined) return absent
  const fallback = options.default
  // The default replaces every undefined, so the value is never undefined at the type level.
  return transformNode<A | undefined, A | undefined, D>(
    absent,
    (input) => Result.succeed(input === undefined ? fallback : input),
    (input) => Result.succeed(Equal.equals(input, fallback) ? undefined : input),
    (derive) => ({
      _tag: "Union",
      members: [
        { _tag: "Check", inner: derive(absent), check: () => isDefined },
        { _tag: "Schema", schema: constantSchema(fallback) },
      ],
    }),
  )
}

// The data-last default is not tied to the grammar's type: a generic outer signature here makes
// overload resolution erase the domain when the call is an argument, such as `parse(optional(g), input)`.
export const optional: {
  (): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<A | undefined, D>
  (options: OptionalOptions<unknown>): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<A, D>
  <A, D extends Domain>(inner: Grammar<A, D>, options: OptionalOptions<NoInfer<A>>): Grammar<A, D>
  <A, D extends Domain>(inner: Grammar<A, D>): Grammar<A | undefined, D>
} = Function.dual(
  (args) => isGrammar(args[0]),
  <A, D extends Domain>(inner: Grammar<A, D>, options?: OptionalOptions<A>): Grammar<A | undefined, D> =>
    optionalNode(inner, options),
)

export interface RepeatOptions {
  readonly min?: number
  readonly max?: number
}

const repeatNode = <A, D extends Domain, S extends Domain>(
  where: string,
  inner: Grammar<A, D>,
  sep: Grammar<void, S>,
  options: RepeatOptions | undefined,
): Grammar<ReadonlyArray<A>, D | S> => {
  const min = options?.min ?? 0
  const max = options?.max
  if (!isCount(min)) throw new RangeError(`${where}: min must be a non-negative safe integer`)
  if (max !== undefined && (!isCount(max) || max < min)) {
    throw new RangeError(`${where}: max must be a safe integer >= min`)
  }
  return make({ _tag: "Repeat", inner, sep, bounds: { _tag: "Between", min, max } })
}

export const many: {
  (options?: RepeatOptions): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<ReadonlyArray<A>, D>
  <A, D extends Domain>(inner: Grammar<A, D>, options?: RepeatOptions): Grammar<ReadonlyArray<A>, D>
} = Function.dual(
  (args) => isGrammar(args[0]),
  <A, D extends Domain>(inner: Grammar<A, D>, options?: RepeatOptions): Grammar<ReadonlyArray<A>, D> =>
    repeatNode("many", inner, empty, options),
)

export const sepBy: {
  <S extends Delimiter>(
    separator: S,
    options?: RepeatOptions,
  ): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<ReadonlyArray<A>, D | DelimiterDomain<S>>
  <A, D extends Domain, S extends Delimiter>(
    inner: Grammar<A, D>,
    separator: S,
    options?: RepeatOptions,
  ): Grammar<ReadonlyArray<A>, D | DelimiterDomain<S>>
} = Function.dual(
  // The data-first form has the separator second; data-last passes options (a plain object) there.
  (args) => args.length > 1 && (Predicate.isString(args[1]) || isGrammar(args[1])),
  <A, D extends Domain, S extends Delimiter>(
    inner: Grammar<A, D>,
    separator: S,
    options?: RepeatOptions,
  ): Grammar<ReadonlyArray<A>, D | DelimiterDomain<S>> => repeatNode("sepBy", inner, toGrammar(separator), options),
)

export const repeat: {
  (count: Ref<number> | number): <A, D extends Domain>(inner: Grammar<A, D>) => Grammar<ReadonlyArray<A>, D>
  <A, D extends Domain>(inner: Grammar<A, D>, count: Ref<number> | number): Grammar<ReadonlyArray<A>, D>
} = Function.dual(
  2,
  <A, D extends Domain>(inner: Grammar<A, D>, count: Ref<number> | number): Grammar<ReadonlyArray<A>, D> =>
    make({ _tag: "Repeat", inner, sep: empty, bounds: { _tag: "Exactly", count: countExpr(count, "repeat") } }),
)

export interface TransformOptions<A, B> {
  /**
   * The schema of every decoded value. Parsing validates the decoded output against it, printing
   * validates the input before encoding, and `codec(grammar)` derives from its type side.
   */
  readonly to: Schema.Schema<B>
  readonly decode: (a: A) => B
  readonly encode: (b: B) => A
}

export const transformNode = <A, B, D extends Domain>(
  inner: Grammar<A, D>,
  decode: (a: A) => Result.Result<B, string>,
  encode: (b: B) => Result.Result<A, string>,
  schema: OutputSchema,
): Grammar<B, D> => make({ _tag: "Transform", inner, decode, encode, schema })

const formatIssue = SchemaIssue.makeFormatterDefault()

// Parse and print errors already say "expected", so drop the formatter's own.
const formatSchemaIssue = (issue: SchemaIssue.Issue): string => formatIssue(issue).replace(/^Expected /, "")

const valueSchema = (schema: Schema.Top): OutputSchema => () => ({ _tag: "Schema", schema })

export const transform: {
  <A, B>(options: TransformOptions<A, B>): <D extends Domain>(inner: Grammar<A, D>) => Grammar<B, D>
  <A, B, D extends Domain>(inner: Grammar<A, D>, options: TransformOptions<A, B>): Grammar<B, D>
} = Function.dual(2, <A, B, D extends Domain>(inner: Grammar<A, D>, options: TransformOptions<A, B>): Grammar<B, D> => {
  const type = Schema.toType(options.to)
  const validate = SchemaParser.decodeUnknownResult(type)
  const valid = (value: B): Result.Result<B, string> =>
    Result.mapBoth(validate(value), { onSuccess: () => value, onFailure: formatSchemaIssue })
  return transformNode(
    inner,
    (value) => valid(options.decode(value)),
    (value) => Result.map(valid(value), options.encode),
    valueSchema(type),
  )
})

/**
 * Runs a schema over the parsed value: parsing decodes it, printing encodes it, and `codec` derives
 * from the schema's type side. A failure is a parse or print error carrying the schema's message.
 *
 * Given a check instead, such as `Schema.isBetween(...)`, the value keeps its type and must pass the
 * check in parse, print and `codec`.
 */
export const via: {
  <A>(check: SchemaAST.Check<A>): <D extends Domain>(inner: Grammar<A, D>) => Grammar<A, D>
  <A, B>(schema: Schema.Codec<B, A>): <D extends Domain>(inner: Grammar<A, D>) => Grammar<B, D>
  <A, D extends Domain>(inner: Grammar<A, D>, check: SchemaAST.Check<A>): Grammar<A, D>
  <A, B, D extends Domain>(inner: Grammar<A, D>, schema: Schema.Codec<B, A>): Grammar<B, D>
} = Function.dual(
  2,
  <A, B, D extends Domain>(
    inner: Grammar<A, D>,
    target: Schema.Codec<B, A> | SchemaAST.Check<A>,
  ): Grammar<any, D> => {
    if (!Schema.isSchema(target)) {
      const validate = SchemaParser.decodeUnknownResult(Schema.Any.check(target))
      const valid = (value: A): Result.Result<A, string> =>
        Result.mapBoth(validate(value), { onSuccess: () => value, onFailure: formatSchemaIssue })
      return transformNode(
        inner,
        valid,
        valid,
        (derive) => ({ _tag: "Check", inner: derive(inner), check: () => target }),
      )
    }
    return transformNode(
      inner,
      (value) => Result.mapError(SchemaParser.decodeUnknownResult(target)(value), formatSchemaIssue),
      (value) => Result.mapError(SchemaParser.encodeUnknownResult(target)(value), formatSchemaIssue),
      valueSchema(Schema.toType(target)),
    )
  },
)

export const filter: {
  <A, B extends A>(
    refinement: (value: A) => value is B,
    name: string,
  ): <I extends A, D extends Domain>(inner: Grammar<I, D>) => Grammar<I & B, D>
  <A>(
    predicate: (value: A) => boolean,
    name: string,
  ): <I extends A, D extends Domain>(inner: Grammar<I, D>) => Grammar<I, D>
  <I, D extends Domain, B extends I>(
    inner: Grammar<I, D>,
    refinement: (value: I) => value is B,
    name: string,
  ): Grammar<I & B, D>
  <I, D extends Domain>(inner: Grammar<I, D>, predicate: (value: I) => boolean, name: string): Grammar<I, D>
} = Function.dual(
  3,
  <I, D extends Domain>(inner: Grammar<I, D>, predicate: (value: I) => boolean, name: string): Grammar<I, D> =>
    make({ _tag: "Filter", inner, predicate, name }),
)

export const skip: {
  <A>(printAs: A): <D extends Domain>(inner: Grammar<A, D>) => Grammar<void, D>
  <A, D extends Domain>(inner: Grammar<A, D>, printAs: A): Grammar<void, D>
} = Function.dual(
  2,
  <A, D extends Domain>(inner: Grammar<A, D>, printAs: A): Grammar<void, D> => make({ _tag: "Skip", inner, printAs }),
)

export const suspend = <A, D extends Domain = "text">(thunk: () => Grammar<A, D>, name?: string): Grammar<A, D> =>
  make({ _tag: "Suspend", thunk, name })

/**
 * Whitespace that parses by `pattern` and prints `print`. The default skips any run, including none,
 * and prints nothing; pass `/\s+/` and `" "` to require a space.
 */
export const whitespace = (pattern: RegExp = /\s*/, print: string = ""): Grammar<void> =>
  regex(pattern, "whitespace").pipe(skip(print))
