import { Pipeable, Predicate, Result, type Types, Utils } from "effect"

import type { ValueNode } from "./internal/value-schema.ts"

const GrammarTypeId: unique symbol = Symbol.for("effect-grammar/Grammar")
const NodeTypeId: unique symbol = Symbol("effect-grammar/Node")
const RefTypeId: unique symbol = Symbol("effect-grammar/Ref")
const DomainTypeId: unique symbol = Symbol("effect-grammar/Domain")
const SyntaxTypeId: unique symbol = Symbol("effect-grammar/Syntax")

export type Domain = "text" | "bytes"

export type Value = {} | null | undefined

export interface AnyGrammar extends Pipeable.Pipeable {
  readonly [NodeTypeId]: Node
  readonly [DomainTypeId]: Domain
  /** True when the grammar produces no value, so a gen may omit it from its return. */
  readonly [SyntaxTypeId]: boolean
}

export interface Grammar<in out A, out D extends Domain = "text"> extends AnyGrammar {
  readonly [GrammarTypeId]: Types.Invariant<A>
  readonly [DomainTypeId]: D
  [Symbol.iterator](): Iterator<Grammar<A, D>, Yielded<A>, Yielded<A>>
}

export type Type<G> = G extends Grammar<infer A, Domain> ? A : never
export type DomainOf<G> = G extends AnyGrammar ? G[typeof DomainTypeId] : never

/** A grammar that consumes and emits no domain-specific input. */
export type NeutralGrammar<A> = Grammar<A, never>

export type Yielded<A> = [A] extends [void] ? void : Ref<A>

export abstract class Ref<out A> {
  // A protected brand is omitted by object-spread inference, so a copy is not a Ref.
  declare protected readonly [RefTypeId]: Types.Covariant<A>
}

export type Denote<T> =
    T extends Ref<infer A> ? A
  : T extends ReadonlyArray<unknown> ? { -readonly [K in keyof T]: Denote<T[K]> }
  : T extends object ? { -readonly [K in keyof T]: Denote<T[K]> }
  : T

class GrammarImpl<A, D extends Domain> implements Grammar<A, D> {
  declare readonly [GrammarTypeId]: Types.Invariant<A>
  declare readonly [DomainTypeId]: D
  readonly [NodeTypeId]: Node
  readonly [SyntaxTypeId]: boolean

  constructor(node: Node) {
    this[NodeTypeId] = node
    this[SyntaxTypeId] = syntaxOf(node)
  }

  pipe() {
    return Pipeable.pipeArguments(this, arguments)
  }

  [Symbol.iterator]() {
    return new Utils.SingleShotGen<Grammar<A, D>, Yielded<A>>(this)
  }
}

Object.defineProperty(GrammarImpl.prototype, GrammarTypeId, { value: GrammarTypeId })

export const make = <A, D extends Domain = "text">(node: Node): Grammar<A, D> => new GrammarImpl<A, D>(node)

export const nodeOf = (grammar: AnyGrammar): Node => grammar[NodeTypeId]

/** Whether a grammar produces no value: it parses to undefined and prints without one. */
export const isSyntax = (grammar: AnyGrammar): boolean => grammar[SyntaxTypeId]

export const isGrammar = <T>(value: T): value is T & AnyGrammar => Predicate.hasProperty(value, GrammarTypeId)

export interface ScopeId {
  readonly _tag: "ScopeId"
}

export type BoundExpr =
  | { readonly _tag: "Ref"; readonly scope: ScopeId; readonly slot: number }
  | { readonly _tag: "Prop"; readonly object: BoundExpr; readonly key: PropertyKey }

export type Expr = BoundExpr | { readonly _tag: "Const"; readonly value: number }

export const isCount = (value: Value): value is number =>
  Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 0

export type MatchKey = string | number | boolean

export interface Case {
  readonly key: MatchKey
  readonly grammar: AnyGrammar
}

export const caseFor = (cases: ReadonlyArray<Case>, value: Value) =>
  cases.find((matchCase) => Object.is(matchCase.key, value))

export type OutputSchema = (derive: (grammar: AnyGrammar) => ValueNode) => ValueNode

export type ValuePath = ReadonlyArray<string | number>

export interface SequenceStep {
  readonly grammar: AnyGrammar
  /** Where the step's value sits in the output, or undefined when the step is omitted. */
  readonly path: ValuePath | undefined
}

/** The returned value of a gen, run forwards to build it and backwards to bind it. */
export type ReturnLayout =
  | { readonly _tag: "Slot"; readonly slot: number }
  | { readonly _tag: "Const"; readonly value: Value }
  | { readonly _tag: "Object"; readonly fields: ReadonlyArray<readonly [string, ReturnLayout]> }
  | { readonly _tag: "Array"; readonly items: ReadonlyArray<ReturnLayout> }

/**
 * How a choice picks the branch to print. `RoundTrip` keeps the first branch whose output reparses
 * to an equal value, `First` keeps the first branch that prints, and `Tag` picks the branch whose
 * key equals the value's `tag` field.
 */
export type ChoicePrint =
  | { readonly _tag: "RoundTrip" }
  | { readonly _tag: "First" }
  | { readonly _tag: "Tag"; readonly tag: string; readonly keys: ReadonlyArray<MatchKey> }

/** An exact, possibly dependent, item count, or a constant range. */
export type RepeatBounds =
  | { readonly _tag: "Exactly"; readonly count: Expr }
  | { readonly _tag: "Between"; readonly min: number; readonly max: number | undefined }

export type Node =
  | { readonly _tag: "Literal"; readonly value: string }
  | { readonly _tag: "Regex"; readonly source: string; readonly flags: string }
  | { readonly _tag: "Take"; readonly count: Expr }
  | {
    readonly _tag: "Sequence"
    readonly scope: ScopeId
    readonly steps: ReadonlyArray<SequenceStep>
    readonly output: ReturnLayout
  }
  | {
    readonly _tag: "Choice"
    readonly options: ReadonlyArray<AnyGrammar>
    readonly print: ChoicePrint
  }
  | { readonly _tag: "Optional"; readonly inner: AnyGrammar }
  | {
    readonly _tag: "Surrounded"
    readonly open: Grammar<void, Domain>
    readonly inner: AnyGrammar
    readonly close: Grammar<void, Domain>
  }
  | { readonly _tag: "Match"; readonly scrutinee: BoundExpr; readonly cases: ReadonlyArray<Case> }
  | {
    readonly _tag: "Repeat"
    readonly inner: AnyGrammar
    readonly sep: Grammar<void, Domain>
    readonly bounds: RepeatBounds
  }
  | {
    readonly _tag: "Transform"
    readonly inner: AnyGrammar
    readonly decode: (a: any) => Result.Result<Value, string>
    readonly encode: (b: any) => Result.Result<Value, string>
    readonly schema: OutputSchema | undefined
  }
  | {
    readonly _tag: "Filter"
    readonly inner: AnyGrammar
    readonly predicate: (a: any) => boolean
    readonly name: string
  }
  | { readonly _tag: "Skip"; readonly inner: AnyGrammar; readonly printAs: Value }
  | { readonly _tag: "Label"; readonly inner: AnyGrammar; readonly name: string }
  | {
    readonly _tag: "Suspend"
    readonly thunk: () => AnyGrammar
    readonly name?: string | undefined
    /** Declared, because the thunk cannot run at construction. Checked when it resolves. */
    readonly syntax: boolean
    resolved?: AnyGrammar | undefined
    resolving?: true | undefined
  }

export type Suspension = Extract<Node, { readonly _tag: "Suspend" }>

export const matchesWhole = (node: Extract<Node, { readonly _tag: "Regex" }>, value: string): boolean =>
  new RegExp(node.source, `${node.flags}y`).exec(value)?.[0].length === value.length

export const refine = (node: Extract<Node, { readonly _tag: "Filter" }>, value: Value): Result.Result<Value, string> =>
  node.predicate(value) ? Result.succeed(value) : Result.fail(node.name)

export const resolve = (node: Suspension): AnyGrammar => {
  if (node.resolved !== undefined) return node.resolved
  const where = `suspend${node.name === undefined ? "" : ` ${JSON.stringify(node.name)}`}`
  if (node.resolving) throw new Error(`${where}: thunk resolved itself while it was being evaluated`)
  node.resolving = true
  try {
    const target = node.thunk()
    if (!isGrammar(target)) throw new TypeError(`${where}: thunk must return a grammar`)
    if (node.syntax && !isSyntax(target)) {
      throw new TypeError(`${where}: declared syntax-only, but its grammar produces a value`)
    }
    node.resolved = target
    return target
  } finally {
    delete node.resolving
  }
}

const syntaxOf = (node: Node): boolean => {
  switch (node._tag) {
    case "Literal":
    case "Skip":
      return true
    case "Regex":
    case "Take":
    case "Repeat":
    case "Transform":
    case "Filter":
      return false
    case "Sequence":
      return (node.output._tag === "Slot" || (node.output._tag === "Const" && node.output.value === undefined))
        && node.steps.every((step) => isSyntax(step.grammar))
    case "Choice":
      return node.print._tag !== "Tag" && node.options.every(isSyntax)
    case "Match":
      return node.cases.every((matchCase) => isSyntax(matchCase.grammar))
    case "Optional":
    case "Surrounded":
    case "Label":
      return isSyntax(node.inner)
    case "Suspend":
      return node.syntax
  }
}
