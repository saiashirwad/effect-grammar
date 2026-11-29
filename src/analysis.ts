import {
  type AnyGrammar,
  type Expr,
  type Node,
  nodeOf,
  type RepeatBounds,
  resolve,
  type ScopeId,
  type Suspension,
} from "./core.ts"
import { exceptionMessage } from "./errors.ts"
import { describe } from "./internal/describe.ts"

export interface GrammarIssue {
  readonly _tag: "OutOfScopeRef" | "EmptyRepetition" | "InvalidSuspend"
  /** Graph edges from the root, with zero-based step, option, and case indices. */
  readonly path: ReadonlyArray<string | number>
  readonly message: string
}

interface Edge {
  readonly path: ReadonlyArray<string | number>
  readonly grammar: AnyGrammar
}

const children = (node: Exclude<Node, { readonly _tag: "Suspend" }>): ReadonlyArray<Edge> => {
  switch (node._tag) {
    case "Literal":
    case "Regex":
    case "Take":
    case "Derive":
      return []
    case "Sequence":
      return node.steps.map(({ grammar }, index) => ({ path: ["steps", index], grammar }))
    case "Surrounded":
      return [
        { path: ["open"], grammar: node.open },
        { path: ["inner"], grammar: node.inner },
        { path: ["close"], grammar: node.close },
      ]
    case "Choice":
      return node.options.map((grammar, index) => ({ path: ["options", index], grammar }))
    case "Match":
      return node.cases.map(({ grammar }, index) => ({ path: ["cases", index, "grammar"], grammar }))
    case "Repeat":
      return [
        { path: ["inner"], grammar: node.inner },
        { path: ["sep"], grammar: node.sep },
      ]
    case "Transform":
    case "Filter":
    case "Optional":
    case "Skip":
    case "Label":
      return [{ path: ["inner"], grammar: node.inner }]
  }
}

type Resolution =
  | { readonly _tag: "Resolved"; readonly grammar: AnyGrammar }
  | { readonly _tag: "Failed"; readonly message: string }
type Resolutions = WeakMap<Suspension, Resolution>

const resolveForDiagnosis = (node: Suspension, resolutions: Resolutions): Resolution => {
  const cached = resolutions.get(node)
  if (cached !== undefined) return cached
  let result: Resolution
  try {
    result = { _tag: "Resolved", grammar: resolve(node) }
  } catch (error) {
    result = { _tag: "Failed", message: exceptionMessage(error) }
  }
  resolutions.set(node, result)
  return result
}

type EmptyMatch = "yes" | "no" | "unknown"

const allMatchEmpty = (grammars: Iterable<AnyGrammar>, seen: Set<Node>, resolutions: Resolutions): EmptyMatch => {
  let result: EmptyMatch = "yes"
  for (const grammar of grammars) {
    const match = matchesEmpty(grammar, seen, resolutions)
    if (match === "no") return "no"
    if (match === "unknown") result = "unknown"
  }
  return result
}

const constantRange = (bounds: RepeatBounds): readonly [number, number | undefined] | undefined => {
  if (bounds._tag === "Between") return [bounds.min, bounds.max]
  const { count } = bounds
  return count._tag === "Const" ? [count.value, count.value] : undefined
}

const matchesEmpty = (grammar: AnyGrammar, seen: Set<Node>, resolutions: Resolutions): EmptyMatch => {
  const node = nodeOf(grammar)
  switch (node._tag) {
    case "Derive":
      return "yes"
    case "Literal":
      return node.value === "" ? "yes" : "no"
    case "Regex":
      return new RegExp(node.source, `${node.flags}y`).exec("") === null ? "no" : "yes"
    case "Take":
      if (node.count._tag !== "Const") return "unknown"
      return node.count.value === 0 ? "yes" : "no"
    case "Sequence":
      return allMatchEmpty(node.steps.map(({ grammar }) => grammar), seen, resolutions)
    case "Surrounded":
      return allMatchEmpty([node.open, node.inner, node.close], seen, resolutions)
    case "Choice": {
      let result: EmptyMatch = "no"
      for (const { grammar } of children(node)) {
        const match = matchesEmpty(grammar, seen, resolutions)
        if (match === "yes") return "yes"
        if (match === "unknown") result = "unknown"
      }
      return result
    }
    case "Match":
      return "unknown"
    case "Optional":
      return "yes"
    case "Repeat": {
      const range = constantRange(node.bounds)
      if (range === undefined) return "unknown"
      const [min, max] = range
      if (max === 0) return "yes"
      const item = matchesEmpty(node.inner, seen, resolutions)
      if (item === "yes") return "no"
      if (item === "unknown") return "unknown"
      return min === 0 ? "yes" : "no"
    }
    case "Transform":
    case "Filter": {
      const inner = matchesEmpty(node.inner, seen, resolutions)
      return inner === "yes" ? "unknown" : inner
    }
    case "Label":
    case "Skip":
      return matchesEmpty(node.inner, seen, resolutions)
    case "Suspend": {
      if (seen.has(node)) return "unknown"
      const target = resolveForDiagnosis(node, resolutions)
      if (target._tag === "Failed") return "unknown"
      seen.add(node)
      const empty = matchesEmpty(target.grammar, seen, resolutions)
      seen.delete(node)
      return empty
    }
  }
}

type ScopePath = ReadonlyArray<ScopeId>

const exprScope = (expr: Expr): ScopeId | undefined =>
  expr._tag === "Ref" ? expr.scope : expr._tag === "Prop" ? exprScope(expr.object) : undefined

const sameScopePath = (left: ScopePath, right: ScopePath): boolean =>
  left.length === right.length && left.every((scope, index) => scope === right[index])

interface Walk {
  readonly issues: Array<GrammarIssue>
  readonly expanding: Set<Suspension>
  readonly expandedUnder: WeakMap<Suspension, Array<ScopePath>>
  readonly resolutions: Resolutions
}

const walk = (grammar: AnyGrammar, active: ScopePath, path: GrammarIssue["path"], state: Walk): void => {
  const node = nodeOf(grammar)

  const checkRef = (expr: Expr, field: string, where: string): void => {
    const scope = exprScope(expr)
    if (scope !== undefined && !active.includes(scope)) {
      state.issues.push({
        _tag: "OutOfScopeRef",
        path: [...path, field],
        message:
          `${where}: uses a ref bound by a gen that is not an ancestor here; a ref works only inside the gen that bound it`,
      })
    }
  }

  const checkProgress = (inner: AnyGrammar, repetition: string): void => {
    if (matchesEmpty(inner, new Set(), state.resolutions) === "yes") {
      state.issues.push({
        _tag: "EmptyRepetition",
        path: [...path, "inner"],
        message: `${repetition} of ${
          describe(inner)
        }, which can match the empty string, so parsing and printing would disagree about zero-width elements`,
      })
    }
  }

  if (node._tag === "Suspend") {
    if (state.expanding.has(node)) return
    const paths = state.expandedUnder.get(node)
    if (paths?.some((previous) => sameScopePath(previous, active))) return
    const target = resolveForDiagnosis(node, state.resolutions)
    if (target._tag === "Failed") {
      state.issues.push({ _tag: "InvalidSuspend", path, message: `invalid suspend: ${target.message}` })
    } else {
      state.expanding.add(node)
      try {
        walk(target.grammar, active, [...path, "resolved"], state)
      } finally {
        state.expanding.delete(node)
      }
    }
    if (paths === undefined) state.expandedUnder.set(node, [active])
    else paths.push(active)
    return
  }

  switch (node._tag) {
    case "Repeat": {
      const { bounds } = node
      if (bounds._tag === "Exactly") {
        checkRef(bounds.count, "count", "repeat")
        if (bounds.count._tag !== "Const" || bounds.count.value > 0) checkProgress(node.inner, "repetition")
      } else if (bounds.max === undefined || bounds.max > 0) {
        checkProgress(node.inner, bounds.max === undefined ? "unbounded repetition" : "repetition")
      }
      break
    }
    case "Match":
      checkRef(node.scrutinee, "scrutinee", "match")
      break
    case "Take":
      checkRef(node.count, "count", "take")
      break
    case "Derive":
      checkRef(node.target, "target", "derive")
      checkRef(node.source, "source", "derive")
      break
  }
  const scopes = node._tag === "Sequence" ? [...active, node.scope] : active
  for (const edge of children(node)) walk(edge.grammar, scopes, [...path, ...edge.path], state)
}

/**
 * Inspect structural problems without running encode, decode, or predicate callbacks.
 * Suspensions resolve for graph inspection; thunk failures and syntax declarations that
 * do not hold become InvalidSuspend issues. Omitted gen steps are checked at construction.
 * Empty-match checks leave dependent and opaque cases to runtime progress checks.
 * An empty issue list does not prove that parsing or printing succeeds for every value.
 */
export const diagnose = (grammar: AnyGrammar): ReadonlyArray<GrammarIssue> => {
  const state: Walk = { issues: [], expanding: new Set(), expandedUnder: new WeakMap(), resolutions: new WeakMap() }
  walk(grammar, [], [], state)
  return state.issues
}
