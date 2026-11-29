import { Pipeable, Predicate, Result, type Types, Utils } from "effect"

import type { ValueNode } from "./internal/value-schema.ts"

const GrammarTypeId: unique symbol = Symbol.for("effect-grammar/Grammar")
const NodeTypeId: unique symbol = Symbol("effect-grammar/Node")
const RefTypeId: unique symbol = Symbol("effect-grammar/Ref")
const DomainTypeId: unique symbol = Symbol("effect-grammar/Domain")
const RuntimeDomainId: unique symbol = Symbol("effect-grammar/RuntimeDomain")

export type Domain = "text" | "bytes"

export type Value = {} | null | undefined

export interface AnyGrammar extends Pipeable.Pipeable {
  readonly [NodeTypeId]: Node
  readonly [DomainTypeId]: Domain
  /** The domain of the grammar's terminals, or undefined when it is neutral or still suspended. */
  readonly [RuntimeDomainId]: Domain | undefined
}

export interface Grammar<in out A, out D extends Domain = "text"> extends AnyGrammar {
  readonly [GrammarTypeId]: Types.Invariant<A>
  readonly [DomainTypeId]: D
  [Symbol.iterator](): Iterator<Grammar<A, D>, Yielded<A>, Yielded<A>>
}

export type Type<G> = G extends Grammar<infer A, Domain> ? A : never
export type DomainOf<G> = G extends AnyGrammar ? G[typeof DomainTypeId] : never

/** Erases a grammar whose terminals mix text and bytes, so no runner accepts it. */
export type Unmixed<D extends Domain> = [Domain] extends [D] ? never : unknown

export type Yielded<A> = [A] extends [void] ? void : Ref<A>

export abstract class RefBase<out A> {
  // A protected brand is omitted by object-spread inference, so a copy is not a Ref.
  declare protected readonly [RefTypeId]: Types.Covariant<A>
}

/** The fields a ref projects: object keys, or tuple indexes and length. Unions with primitives have none. */
type Projection<A> =
    [A] extends [Uint8Array | ((...args: any) => any)] ? unknown
  : [A] extends [ReadonlyArray<unknown>] ? { readonly [K in Extract<keyof A, `${number}` | "length">]: Ref<A[K]> }
  : [A] extends [object] ? { readonly [K in keyof A]: Ref<A[K]> }
  : unknown

/** A value bound by an earlier step. Reading a field returns a ref to that field. */
export type Ref<A> = RefBase<A> & Projection<A>

export type Denote<T> =
    T extends RefBase<infer A> ? A
  : T extends ReadonlyArray<unknown> ? { -readonly [K in keyof T]: Denote<T[K]> }
  : T extends object ? { -readonly [K in keyof T]: Denote<T[K]> }
  : T

class GrammarImpl<A, D extends Domain> implements Grammar<A, D> {
  declare readonly [GrammarTypeId]: Types.Invariant<A>
  declare readonly [DomainTypeId]: D
  readonly [NodeTypeId]: Node
  readonly [RuntimeDomainId]: Domain | undefined

  constructor(node: Node) {
    this[NodeTypeId] = node
    this[RuntimeDomainId] = domainOfNode(node)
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

/**
 * Whether a grammar produces no value: it parses to undefined and prints without one. "unknown"
 * means the answer hangs on a suspension that has not resolved yet. A suspension that is already
 * being visited counts as syntax, so a cycle alone never adds a value.
 */
export const syntaxState = (grammar: AnyGrammar, seen: Set<Suspension> = new Set()): "yes" | "no" | "unknown" =>
  syntaxOf(nodeOf(grammar), seen)

/** The unresolved suspensions an "unknown" syntax answer waits on. */
export const pendingSuspensions = (
  grammar: AnyGrammar,
  found: Set<Suspension> = new Set(),
  seen: Set<AnyGrammar> = new Set(),
): Set<Suspension> => {
  if (seen.has(grammar)) return found
  seen.add(grammar)
  const node = nodeOf(grammar)
  if (node._tag === "Suspend") {
    if (node.resolved === undefined) found.add(node)
    else pendingSuspensions(node.resolved, found, seen)
    return found
  }
  for (const child of childrenOf(node)) pendingSuspensions(child, found, seen)
  return found
}

/** The domain found at construction, without resolving any suspension. */
export const builtDomain = (grammar: AnyGrammar): Domain | undefined => grammar[RuntimeDomainId]

/**
 * The domain a grammar's terminals belong to, or undefined for a neutral grammar. Construction
 * cannot see through a suspension, so a grammar that still reads neutral resolves its suspensions
 * here, which runs their thunks.
 */
export const domainOf = (grammar: AnyGrammar, seen: Set<Suspension> = new Set()): Domain | undefined => {
  const domain = grammar[RuntimeDomainId]
  if (domain !== undefined) return domain
  const node = nodeOf(grammar)
  let targets: ReadonlyArray<AnyGrammar>
  if (node._tag === "Suspend") {
    if (seen.has(node)) return undefined
    seen.add(node)
    try {
      targets = [resolve(node)]
    } catch {
      return undefined
    }
  } else {
    targets = childrenOf(node)
  }
  for (const target of targets) {
    const found = domainOf(target, seen)
    if (found !== undefined) return found
  }
  return undefined
}

export const isGrammar = <T>(value: T): value is T & AnyGrammar => Predicate.hasProperty(value, GrammarTypeId)

export interface ScopeId {
  readonly _tag: "ScopeId"
}

export type BoundExpr =
  | { readonly _tag: "Ref"; readonly scope: ScopeId; readonly slot: number }
  | { readonly _tag: "Prop"; readonly object: BoundExpr; readonly key: PropertyKey }

export type SlotExpr = Extract<BoundExpr, { readonly _tag: "Ref" }>

export type Expr = BoundExpr | { readonly _tag: "Const"; readonly value: number }

export const isCount = (value: Value): value is number =>
  Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 0

export type MatchKey = string | number | boolean

export interface Case {
  readonly key: string
  readonly grammar: AnyGrammar
}

/** Case keys are object keys, so a numeric selector is compared by its text. */
export const matches = (key: string, selector: Value): boolean =>
  Object.is(key, Predicate.isNumber(selector) ? String(selector) : selector)

export const caseFor = (cases: ReadonlyArray<Case>, value: Value) =>
  cases.find((matchCase) => matches(matchCase.key, value))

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
 * How a choice picks the branch to print. `First` keeps the first branch that prints, `RoundTrip`
 * keeps the first branch whose output reparses to an equal value, and `Tag` picks the branch whose
 * key equals the value's `tag` field. The keys are read on first use, once suspensions can resolve.
 */
export type ChoicePrint =
  | { readonly _tag: "First" }
  | { readonly _tag: "RoundTrip" }
  | { readonly _tag: "Tag"; readonly tag: string; readonly keys: () => ReadonlyArray<MatchKey> }

/** An exact, possibly dependent, item count, or a constant range. */
export type RepeatBounds =
  | { readonly _tag: "Exactly"; readonly count: Expr }
  | { readonly _tag: "Between"; readonly min: number; readonly max: number | undefined }

export interface DeriveNode {
  readonly _tag: "Derive"
  readonly target: SlotExpr
  readonly source: BoundExpr
  readonly compute: (source: any) => Value
  /** Names the target in messages. The gen fills it in when it compiles. */
  readonly field: string
}

export type Node =
  | { readonly _tag: "Literal"; readonly value: string; readonly domain: Domain | undefined }
  | { readonly _tag: "Regex"; readonly source: string; readonly flags: string; readonly domain: Domain | undefined }
  | { readonly _tag: "Take"; readonly count: Expr; readonly domain: Domain | undefined }
  | {
    readonly _tag: "Sequence"
    readonly scope: ScopeId
    readonly steps: ReadonlyArray<SequenceStep>
    readonly output: ReturnLayout
    /** The Derive steps, which printing settles before it prints any step. */
    readonly derived: ReadonlyArray<DeriveNode>
  }
  | DeriveNode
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
    readonly schema: OutputSchema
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
    /** Checks that wait for the thunk, such as a gen omitting this step, run when it resolves. */
    waiting?: Array<() => void> | undefined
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
    node.resolved = target
    const waiting = node.waiting
    delete node.waiting
    try {
      for (const check of waiting ?? []) check()
    } catch (error) {
      delete node.resolved
      node.waiting = waiting
      throw error
    }
    return target
  } finally {
    delete node.resolving
  }
}

const allSyntax = (grammars: ReadonlyArray<AnyGrammar>, seen: Set<Suspension>): "yes" | "no" | "unknown" => {
  let state: "yes" | "unknown" = "yes"
  for (const grammar of grammars) {
    const next = syntaxState(grammar, seen)
    if (next === "no") return "no"
    if (next === "unknown") state = "unknown"
  }
  return state
}

const syntaxOf = (node: Node, seen: Set<Suspension>): "yes" | "no" | "unknown" => {
  switch (node._tag) {
    case "Literal":
    case "Skip":
    case "Derive":
      return "yes"
    case "Regex":
    case "Take":
    case "Repeat":
    case "Transform":
    case "Filter":
      return "no"
    case "Sequence":
      return (node.output._tag === "Slot" || (node.output._tag === "Const" && node.output.value === undefined))
        ? allSyntax(node.steps.map((step) => step.grammar), seen)
        : "no"
    case "Choice":
      return node.print._tag !== "Tag" ? allSyntax(node.options, seen) : "no"
    case "Match":
      return allSyntax(node.cases.map((matchCase) => matchCase.grammar), seen)
    case "Optional":
    case "Surrounded":
    case "Label":
      return syntaxState(node.inner, seen)
    case "Suspend": {
      if (seen.has(node)) return "yes"
      if (node.resolved === undefined) return "unknown"
      seen.add(node)
      try {
        return syntaxState(node.resolved, seen)
      } finally {
        seen.delete(node)
      }
    }
  }
}

const mergeDomains = (grammars: ReadonlyArray<AnyGrammar>): Domain | undefined => {
  let found: Domain | undefined
  for (const grammar of grammars) {
    const domain = grammar[RuntimeDomainId]
    if (domain === undefined) continue
    if (found !== undefined && found !== domain) throw new TypeError("grammar mixes text and bytes terminals")
    found = domain
  }
  return found
}

const childrenOf = (node: Node): ReadonlyArray<AnyGrammar> => {
  switch (node._tag) {
    case "Literal":
    case "Regex":
    case "Take":
    case "Derive":
    case "Suspend":
      return []
    case "Sequence":
      return node.steps.map((step) => step.grammar)
    case "Choice":
      return node.options
    case "Match":
      return node.cases.map((matchCase) => matchCase.grammar)
    case "Surrounded":
      return [node.open, node.inner, node.close]
    case "Repeat":
      return [node.inner, node.sep]
    case "Optional":
    case "Transform":
    case "Filter":
    case "Skip":
    case "Label":
      return [node.inner]
  }
}

const domainOfNode = (node: Node): Domain | undefined =>
  node._tag === "Literal" || node._tag === "Regex" || node._tag === "Take"
    ? node.domain
    : mergeDomains(childrenOf(node))
