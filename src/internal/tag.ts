import { Predicate } from "effect"

import { type AnyGrammar, type MatchKey, nodeOf, resolve, type Value } from "../core.ts"
import { describe } from "./describe.ts"

/** A branch that cannot be read until its suspension resolves. */
const Pending = Symbol.for("effect-grammar/Pending")
type Constants = ReadonlyMap<string, MatchKey> | typeof Pending | undefined

/** What a read may look through. Gen layouts and wrappers that keep the value are always read. */
interface Reach {
  /** Read a transform's inner grammar, trusting its output keeps the field. */
  readonly transforms: boolean
  /** Resolve suspensions. Otherwise a suspension leaves the branch pending. */
  readonly suspensions: boolean
}

const isKey = (value: Value): value is MatchKey =>
  Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)

/** The constant a grammar always produces, read from the layout of a gen or `as`. */
const constantOf = (grammar: AnyGrammar): MatchKey | undefined => {
  const node = nodeOf(grammar)
  switch (node._tag) {
    case "Sequence":
      return node.output._tag === "Const" && isKey(node.output.value) ? node.output.value : undefined
    case "Label":
    case "Filter":
    case "Surrounded":
      return constantOf(node.inner)
    default:
      return undefined
  }
}

const constantsOf = (grammar: AnyGrammar, reach: Reach, seen: Set<AnyGrammar> = new Set()): Constants => {
  const node = nodeOf(grammar)
  switch (node._tag) {
    case "Sequence": {
      if (node.output._tag !== "Object") return undefined
      const fields = new Map<string, MatchKey>()
      for (const [name, layout] of node.output.fields) {
        const key = layout._tag === "Const"
          ? isKey(layout.value) ? layout.value : undefined
          : layout._tag === "Slot"
          ? constantOf(node.steps[layout.slot]!.grammar)
          : undefined
        if (key !== undefined) fields.set(name, key)
      }
      return fields
    }
    case "Label":
    case "Filter":
    case "Surrounded":
      return constantsOf(node.inner, reach, seen)
    case "Transform":
      return reach.transforms ? constantsOf(node.inner, reach, seen) : undefined
    case "Suspend": {
      if (!reach.suspensions) return Pending
      if (seen.has(grammar)) return undefined
      seen.add(grammar)
      return constantsOf(resolve(node), reach, seen)
    }
    default:
      return undefined
  }
}

/** The first field every branch fixes to a distinct constant, or undefined when none does. */
export const detectTag = (
  options: ReadonlyArray<AnyGrammar>,
): { readonly tag: string; readonly keys: ReadonlyArray<MatchKey> } | undefined => {
  if (options.length < 2) return undefined
  const reach = { transforms: false, suspensions: false }
  const all = options.map((option) => constantsOf(option, reach))
  const first = all[0]
  if (first === undefined || first === Pending) return undefined
  for (const tag of first.keys()) {
    const keys = all.map((constants) =>
      constants === undefined || constants === Pending ? undefined : constants.get(tag)
    )
    if (keys.every((key) => key !== undefined) && new Set(keys).size === keys.length) {
      // SAFETY: every key was just checked to be defined.
      return { tag, keys: keys as ReadonlyArray<MatchKey> }
    }
  }
  return undefined
}

const readKeys = (
  options: ReadonlyArray<AnyGrammar>,
  tag: string,
  reach: Reach,
): ReadonlyArray<MatchKey> | undefined => {
  const keys: Array<MatchKey> = []
  for (const [index, option] of options.entries()) {
    const constants = constantsOf(option, reach)
    if (constants === Pending) return undefined
    const key = constants?.get(tag)
    if (key === undefined) {
      throw new RangeError(
        `choice: by "${tag}" cannot read a constant ${tag} field from branch ${index + 1} (${describe(option)})`,
      )
    }
    if (keys.includes(key)) throw new RangeError(`choice: duplicate ${tag} value ${String(key)}`)
    keys.push(key)
  }
  return keys
}

/**
 * The branch keys for a tag the caller named. Throws now when a branch visibly lacks the tag.
 * Branches behind a suspension are read on first use, so a recursive grammar can be built before
 * its parts exist.
 */
export const forcedTag = (options: ReadonlyArray<AnyGrammar>, tag: string): () => ReadonlyArray<MatchKey> => {
  let keys = readKeys(options, tag, { transforms: true, suspensions: false })
  return () => (keys ??= readKeys(options, tag, { transforms: true, suspensions: true })!)
}
