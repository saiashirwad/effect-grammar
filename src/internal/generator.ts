import { Equal, Predicate, Result } from "effect"

import {
  type AnyGrammar,
  type BoundExpr,
  type Denote,
  type DeriveNode,
  type Domain,
  type DomainOf,
  type Expr,
  type Grammar,
  isGrammar,
  make,
  type Node,
  nodeOf,
  pendingSuspensions,
  type Ref,
  RefBase,
  type ReturnLayout,
  type ScopeId,
  type SequenceStep,
  type SlotExpr,
  syntaxState,
  type Value,
  type ValuePath,
} from "../core.ts"
import { exceptionMessage, preview, type PrintIssue } from "../errors.ts"
import { describeStep } from "./describe.ts"
import { atPath, catchResult, inspect } from "./runtime.ts"

interface Scope {
  readonly id: ScopeId
  open: boolean
}

interface RefEntry {
  readonly expr: BoundExpr
  readonly scope: Scope
}

const escaped = (): never => {
  throw new TypeError(
    "a Grammar.Ref has no value until parse or print time, so it cannot be compared, "
      + "added, or interpolated here; branch on it with Grammar.match instead",
  )
}

class RefImpl<A> extends RefBase<A> {
  [Symbol.toPrimitive]() {
    return escaped()
  }

  override valueOf() {
    return escaped()
  }

  override toString() {
    return escaped()
  }
}

const refs = new WeakMap<object, RefEntry>()

const noEnumeration = (): never => {
  throw new TypeError(
    "a Grammar.Ref cannot be spread or enumerated; return the whole ref and use transform to reshape its value",
  )
}

/**
 * A string key that is not inherited from Object.prototype reads a field, so `ref.size` is a ref to
 * the `size` field. Symbol keys pass through, which keeps `yield*`, Equal, Hash and inspection working.
 * While the gen is being built, `then` and `toJSON` are fields too: a non-callable one is ignored by
 * promises and JSON. A finished ref reads them as undefined.
 */
const refFor = <A>(expr: BoundExpr, scope: Scope): Ref<A> => {
  // A ref reads every field of A as a ref, which the Projection type states, and no class can declare that.
  const base: Ref<A> = Object.create(RefImpl.prototype)
  const proxy = new Proxy<Ref<A>>(base, {
    get(target, key, receiver) {
      // oxlint-disable-next-line anti-slop/no-reflect-get -- A proxy trap forwards the read unchanged.
      if (Predicate.isSymbol(key) || key in target) return Reflect.get(target, key, receiver)
      if (!scope.open) {
        // A finished ref must stay non-thenable and JSON-safe, so a stray await or stringify does not throw.
        if (key === "then" || key === "toJSON") return undefined
        throw new Error(
          `field ${
            JSON.stringify(key)
          }: this ref is out of scope; a ref can only be used inside the gen that bound it, while that gen is being built`,
        )
      }
      return refFor({ _tag: "Prop", object: expr, key }, scope)
    },
    ownKeys: noEnumeration,
  })
  refs.set(proxy, { expr, scope })
  return proxy
}

const entryOf = (ref: RefBase<Value>): RefEntry => {
  const entry = refs.get(ref)
  if (entry === undefined) throw new TypeError("expected a Grammar.Ref")
  return entry
}

const isRef = (value: Value): value is RefBase<Value> => Predicate.isObject(value) && refs.has(value)

const entryInScope = (ref: RefBase<Value>, where: string): RefEntry => {
  const entry = entryOf(ref)
  if (!entry.scope.open) {
    throw new Error(
      `${where}: this ref is out of scope; a ref can only be used inside the gen that bound it, while that gen is being built`,
    )
  }
  return entry
}

export const assertInScope = (ref: RefBase<Value>, where: string): BoundExpr => entryInScope(ref, where).expr

/**
 * Binds a wire-only field: the printer computes `target` as `compute(source)`, so a gen may leave
 * `target` out of its return. Parsing checks the parsed target against the same computation with
 * Equal.equals. `target` must be a whole step's ref and `source` a ref, or a projection of one,
 * from the same gen.
 */
export const derive = <T, S>(target: Ref<T>, source: Ref<S>, compute: (source: S) => T): Grammar<void, never> => {
  const { expr: targetExpr } = entryInScope(target, "derive")
  const { expr: sourceExpr } = entryInScope(source, "derive")
  if (targetExpr._tag !== "Ref") {
    throw new Error("derive: the target must be the ref of a whole step, not one of its fields")
  }
  return make({ _tag: "Derive", target: targetExpr, source: sourceExpr, compute, field: "" })
}

const rootOf = (expr: BoundExpr): SlotExpr => (expr._tag === "Ref" ? expr : rootOf(expr.object))

const omittedValue = (where: string, grammar: AnyGrammar, slot: number): Error => {
  return new Error(
    `${where}: ${describeStep(grammar, slot)} is parsed but not returned; return it, or discard it with skip`,
  )
}

/**
 * An omitted step must produce no value. When that hangs on a suspension, the check waits for the
 * thunk to resolve, since it cannot run at construction.
 */
const requireSyntax = (where: string, grammar: AnyGrammar, slot: number): void => {
  const state = syntaxState(grammar)
  if (state === "no") throw omittedValue(where, grammar, slot)
  if (state === "yes") return
  const recheck = (): void => {
    const next = syntaxState(grammar)
    if (next === "no") throw omittedValue(where, grammar, slot)
    if (next === "unknown") waitOn()
  }
  const waitOn = (): void => {
    for (const suspension of pendingSuspensions(grammar)) (suspension.waiting ??= []).push(recheck)
  }
  waitOn()
}

/** Builds a Sequence node. Every omitted step must produce no value, so printing never has to invent one. */
const compileSequence = (
  where: string,
  scope: ScopeId,
  grammars: ReadonlyArray<AnyGrammar>,
  output: ReturnLayout,
): Extract<Node, { readonly _tag: "Sequence" }> => {
  const paths: Array<ValuePath | undefined> = Array.from({ length: grammars.length }, () => undefined)
  const collect = (layout: ReturnLayout, path: ValuePath): void => {
    switch (layout._tag) {
      case "Slot":
        if (paths[layout.slot] !== undefined) {
          throw new Error(
            `${where}: ${
              describeStep(grammars[layout.slot]!, layout.slot)
            } is returned twice, so printing could not tell which copy to read`,
          )
        }
        paths[layout.slot] = path
        return
      case "Const":
        return
      case "Object":
        for (const [key, field] of layout.fields) collect(field, [...path, key])
        return
      case "Array":
        layout.items.forEach((item, index) => collect(item, [...path, index]))
    }
  }
  collect(output, [])

  const derives: Array<DeriveNode> = []
  const targets = new Set<number>()
  const steps = grammars.map((grammar, slot): SequenceStep => {
    const node = nodeOf(grammar)
    if (node._tag !== "Derive") return { grammar, path: paths[slot] }
    for (const expr of [node.target, node.source]) {
      if (rootOf(expr).scope !== scope) {
        throw new Error(`${where}: derive takes refs bound by the same gen that holds it`)
      }
    }
    const { slot: target } = node.target
    const field = describeStep(grammars[target]!, target)
    if (syntaxState(grammars[target]!) === "yes") throw new Error(`${where}: derive target ${field} produces no value`)
    if (targets.has(target)) throw new Error(`${where}: ${field} is derived twice`)
    targets.add(target)
    const named = { ...node, field }
    derives.push(named)
    return { grammar: make(named), path: undefined }
  })
  for (const { source, target, field } of derives) {
    const { slot: root } = rootOf(source)
    if (root === target.slot) throw new Error(`${where}: ${field} cannot be derived from itself`)
    if (paths[root] === undefined && !targets.has(root)) {
      throw new Error(
        `${where}: ${field} is derived from ${
          describeStep(grammars[root]!, root)
        }, which the gen does not return, so printing could not read it`,
      )
    }
  }
  for (const [slot, grammar] of grammars.entries()) {
    if (paths[slot] === undefined && !targets.has(slot)) requireSyntax(where, grammar, slot)
  }
  return { _tag: "Sequence", scope, steps, output, derived: derives }
}

export const sequence = <A, D extends Domain>(
  where: string,
  scope: ScopeId,
  grammars: ReadonlyArray<AnyGrammar>,
  output: ReturnLayout,
): Grammar<A, D> => make(compileSequence(where, scope, grammars, output))

const captureOutput = (value: Value, scope: ScopeId, active: WeakSet<object> = new WeakSet()): ReturnLayout => {
  if (isRef(value)) {
    const { expr } = entryOf(value)
    if (expr._tag === "Ref") {
      if (expr.scope !== scope) {
        throw new Error("gen: the return holds a ref bound by another gen; return it from the gen that bound it")
      }
      return { _tag: "Slot", slot: expr.slot }
    }
    throw new Error(
      "gen: the return holds a property ref; return the whole bound ref and use transform to reshape its value",
    )
  }
  if (isGrammar(value)) {
    throw new Error("gen: the return holds a grammar; yield* it to bind its value, then return the ref")
  }
  if (
    value === null
    || value === undefined
    || Predicate.isString(value)
    || Predicate.isNumber(value)
    || Predicate.isBoolean(value)
    || Predicate.isBigInt(value)
  ) {
    return { _tag: "Const", value }
  }
  if (!Predicate.isObjectOrArray(value)) {
    throw new TypeError("gen: the return pattern contains an unsupported constant")
  }
  if (active.has(value)) throw new TypeError("gen: the return pattern is cyclic")
  if (Object.getOwnPropertySymbols(value).length !== 0) {
    throw new TypeError("gen: the return pattern contains symbol fields")
  }

  active.add(value)
  try {
    if (Array.isArray(value)) {
      const names = Object.getOwnPropertyNames(value)
      if (names.length !== value.length + 1) {
        throw new TypeError("gen: return arrays must be dense tuples without extra fields")
      }
      const items: Array<ReturnLayout> = []
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
        if (descriptor?.enumerable !== true) {
          throw new TypeError("gen: return arrays must be dense tuples without extra fields")
        }
        items.push(captureOutput(value[index], scope, active))
      }
      return { _tag: "Array", items }
    }

    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError("gen: return objects must have Object.prototype or a null prototype")
    }
    const fields: Array<readonly [string, ReturnLayout]> = []
    for (const key of Object.getOwnPropertyNames(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor?.enumerable !== true) {
        throw new TypeError("gen: return object fields must be enumerable")
      }
      fields.push([key, captureOutput(value[key], scope, active)])
    }
    return { _tag: "Object", fields }
  } finally {
    active.delete(value)
  }
}

export const gen = <Y extends AnyGrammar, R>(run: () => Generator<Y, R, unknown>): Grammar<Denote<R>, DomainOf<Y>> => {
  const iterator = run()
  const grammars: Array<AnyGrammar> = []
  const scope: Scope = { id: { _tag: "ScopeId" }, open: true }
  try {
    let result = iterator.next()
    while (!result.done) {
      const grammar = result.value
      if (!isGrammar(grammar)) throw new TypeError("gen: only a grammar can be yielded")
      const slot = grammars.push(grammar) - 1
      result = iterator.next(refFor({ _tag: "Ref", scope: scope.id, slot }, scope))
    }
    return make(compileSequence("gen", scope.id, grammars, captureOutput(result.value, scope.id)))
  } finally {
    scope.open = false
  }
}

export const Unbound = Symbol("effect-grammar/Unbound")

export interface Frame {
  readonly scope: ScopeId
  readonly parent: Frame | undefined
  readonly values: Array<Value>
}

export const frame = (scope: ScopeId, slotCount: number, parent: Frame | undefined): Frame => ({
  scope,
  parent,
  values: Array.from({ length: slotCount }, () => Unbound),
})

export const evaluate = (expr: Expr, env: Frame | undefined): Value => {
  if (expr._tag === "Const") return expr.value
  if (expr._tag === "Ref") {
    for (let current = env; current !== undefined; current = current.parent) {
      if (current.scope === expr.scope) return current.values[expr.slot]
    }
    return Unbound
  }
  const object = evaluate(expr.object, env)
  if (object === Unbound || !Predicate.isObjectOrArray(object)) return Unbound
  // SAFETY: objects and arrays support property-key access; only own fields are evaluated.
  const fields = object as Readonly<Record<PropertyKey, Value>>
  return Object.hasOwn(fields, expr.key) ? fields[expr.key] : Unbound
}

const setOwn = (object: Record<string, Value>, key: string, value: Value): void => {
  Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true })
}

export const assembleOutput = (layout: ReturnLayout, env: Frame): Value => {
  switch (layout._tag) {
    case "Slot":
      return env.values[layout.slot]
    case "Const":
      return layout.value
    case "Object": {
      const object: Record<string, Value> = {}
      for (const [key, field] of layout.fields) {
        const value = assembleOutput(field, env)
        if (value === Unbound) return Unbound
        setOwn(object, key, value)
      }
      return object
    }
    case "Array": {
      const items: Array<Value> = []
      for (const item of layout.items) {
        const value = assembleOutput(item, env)
        if (value === Unbound) return Unbound
        items.push(value)
      }
      return items
    }
  }
}

const validateOwnKeys = (
  value: Readonly<Record<string, Value>>,
  fields: ReadonlyArray<string>,
): Result.Result<Array<string | symbol>, PrintIssue> => {
  const keys = inspect(
    value,
    `an inspectable object with exactly the fields ${fields.join(", ")}`,
    () => {
      const keys = Reflect.ownKeys(value)
      for (const key of keys) Object.getOwnPropertyDescriptor(value, key)
      return keys
    },
    (message) => `could not inspect own fields: ${message}`,
  )
  if (Result.isFailure(keys)) return keys
  return keys.success.every((key) => Predicate.isString(key) && fields.includes(key))
    ? keys
    : Result.fail({
      _tag: "InvalidValue",
      expected: `exactly the fields ${fields.join(", ")}`,
      actual: value,
      detail: "unexpected own field",
    })
}

export const bindOutput = (layout: ReturnLayout, value: Value, env: Frame): Result.Result<void, PrintIssue> => {
  return catchResult(
    () => bindLayout(layout, value, env),
    (error): PrintIssue => ({
      _tag: "InvalidValue",
      expected: `an inspectable ${layout._tag.toLowerCase()} pattern value`,
      actual: value,
      detail: exceptionMessage(error),
    }),
  )
}

const bindLayout = (layout: ReturnLayout, value: Value, env: Frame): Result.Result<void, PrintIssue> => {
  switch (layout._tag) {
    case "Slot":
      env.values[layout.slot] = value
      return Result.void
    case "Const":
      return Equal.equals(value, layout.value)
        ? Result.void
        : Result.fail({ _tag: "ConstantMismatch", expected: layout.value, actual: value })
    case "Object": {
      if (!Predicate.isObject(value)) {
        return Result.fail({ _tag: "TypeMismatch", expected: "an object", actual: value })
      }
      const keys = validateOwnKeys(
        value,
        layout.fields.map(([key]) => key),
      )
      if (Result.isFailure(keys)) return Result.fail(keys.failure)
      for (const [key, field] of layout.fields) {
        if (!keys.success.includes(key)) {
          return Result.fail({ _tag: "AtPath", path: key, issue: { _tag: "MissingField", field: key } })
        }
        const read = inspect(value, "a readable field", () => value[key])
        if (Result.isFailure(read)) return atPath(key, Result.fail(read.failure))
        const result = atPath(key, bindOutput(field, read.success, env))
        if (Result.isFailure(result)) return result
      }
      return Result.void
    }
    case "Array": {
      if (!Array.isArray(value)) return Result.fail({ _tag: "TypeMismatch", expected: "an array", actual: value })
      if (value.length !== layout.items.length) {
        return Result.fail({
          _tag: "InvalidValue",
          expected: `${layout.items.length} items`,
          actual: value.length,
          detail: `expected ${layout.items.length} items, got ${value.length}`,
        })
      }
      for (const [index, item] of layout.items.entries()) {
        const read = inspect(value, "a readable array element", () => value[index])
        if (Result.isFailure(read)) return atPath(index, Result.fail(read.failure))
        const result = atPath(index, bindOutput(item, read.success, env))
        if (Result.isFailure(result)) return result
      }
      return Result.void
    }
  }
}

/**
 * Fills each derived target from its source before any step prints. A target the return also holds
 * must already equal the derived value.
 */
export const settleDerived = (
  node: Extract<Node, { readonly _tag: "Sequence" }>,
  env: Frame,
): Result.Result<void, PrintIssue> => {
  for (const step of node.derived) {
    const source = evaluate(step.source, env)
    if (source === Unbound) return Result.fail({ _tag: "MissingBinding", binding: `the source of ${step.field}` })
    const computed = step.compute(source)
    const held = env.values[step.target.slot]
    if (held !== Unbound && !Equal.equals(held, computed)) {
      const path = node.steps[step.target.slot]!.path ?? []
      const issue: PrintIssue = {
        _tag: "InvalidValue",
        expected: `${step.field} to equal its derived value ${preview(computed)}`,
        actual: held,
      }
      return Result.fail(
        path.reduceRight((inner, part): PrintIssue => ({ _tag: "AtPath", path: part, issue: inner }), issue),
      )
    }
    env.values[step.target.slot] = computed
  }
  return Result.void
}
