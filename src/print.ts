import { Equal, Predicate, Result } from "effect"

import {
  type AnyGrammar,
  caseFor,
  type ChoicePrint,
  type Domain,
  domainOf,
  type Grammar,
  isCount,
  matchesWhole,
  nodeOf,
  refine,
  type RepeatBounds,
  resolve,
  type Suspension,
  type Unmixed,
  type Value,
} from "./core.ts"
import { describeRoundTrip, exceptionMessage, preview, PrintError, type PrintIssue } from "./errors.ts"
import { fromByteString, nonByte, toByteString } from "./internal/bytes.ts"
import { describe } from "./internal/describe.ts"
import { bindOutput, evaluate, type Frame, frame, settleDerived, Unbound } from "./internal/generator.ts"
import { atPath, catchResult, inspect } from "./internal/runtime.ts"
import { parseWithEnv } from "./parse.ts"

interface State {
  readonly domain: Domain
  readonly activeFor: Map<Suspension, Set<Value>>
}

type Printed = Result.Result<string, PrintIssue>

const fail = (issue: PrintIssue): Printed => Result.fail(issue)

const invalid = (expected: string, actual: Value, detail?: string): Printed =>
  fail({ _tag: "InvalidValue", expected, actual, detail })

const roundTripIssue = (
  grammar: AnyGrammar,
  value: Value,
  printed: string,
  env: Frame | undefined,
  domain: Domain,
): PrintIssue | undefined => {
  if (domain === "bytes" && nonByte.test(printed)) {
    return { _tag: "InvalidValue", expected: "only bytes to be printed", actual: value }
  }
  const output = domain === "bytes" ? fromByteString(printed) : printed
  const back = parseWithEnv(grammar, printed, env, domain)
  if (Result.isFailure(back)) return { _tag: "RoundTrip", value, printed: output, error: back.failure.message }
  const equal = inspect(value, "round-trip equality", () => Equal.equals(back.success, value))
  if (Result.isFailure(equal)) return equal.failure
  return equal.success ? undefined : { _tag: "RoundTrip", value, printed: output, parsed: back.success }
}

const printCount = (count: Value, what: string): Result.Result<number, PrintIssue> => {
  if (count === Unbound) return Result.fail({ _tag: "MissingBinding", binding: what })
  if (!isCount(count)) return Result.fail({ _tag: "InvalidValue", expected: "a non-negative count", actual: count })
  return Result.succeed(count)
}

const repeatRange = (
  bounds: RepeatBounds,
  env: Frame | undefined,
): Result.Result<readonly [number, number], PrintIssue> =>
  bounds._tag === "Between"
    ? Result.succeed([bounds.min, bounds.max ?? Infinity])
    : Result.map(printCount(evaluate(bounds.count, env), "repeat count"), (count) => [count, count])

const printItems = (
  inner: AnyGrammar,
  items: ReadonlyArray<Value>,
  separator: string,
  env: Frame | undefined,
  state: State,
): Printed => {
  let text = ""
  for (let index = 0; index < items.length; index++) {
    const result = Result.flatMap(
      inspect(items, "a readable array element", () => items[index]),
      (item) => printGrammar(inner, item, env, state),
    )
    if (Result.isFailure(result)) return atPath(index, result)
    text += index === 0 ? result.success : separator + result.success
  }
  return Result.succeed(text)
}

const printTagged = (
  options: ReadonlyArray<AnyGrammar>,
  { tag, keys }: Extract<ChoicePrint, { readonly _tag: "Tag" }>,
  value: Value,
  env: Frame | undefined,
  state: State,
): Printed => {
  if (!Predicate.isObject(value)) {
    return fail({ _tag: "TypeMismatch", expected: `an object with a ${tag} field`, actual: value })
  }
  const key = atPath(
    tag,
    inspect(value, "a readable field", () => (Object.hasOwn(value, tag) ? value[tag] : Unbound)),
  )
  if (Result.isFailure(key)) return fail(key.failure)
  if (key.success === Unbound) {
    return fail({ _tag: "TypeMismatch", expected: `an object with a ${tag} field`, actual: value })
  }
  const index = keys.findIndex((candidate) => Object.is(candidate, key.success))
  if (index === -1) return invalid(`${tag} to be one of ${keys.map((key) => preview(key)).join(", ")}`, key.success)
  return printGrammar(options[index]!, value, env, state)
}

const printGrammar = (grammar: AnyGrammar, value: Value, env: Frame | undefined, state: State): Printed => {
  return catchResult(
    () => printNode(grammar, value, env, state),
    (error): PrintIssue => ({
      _tag: "InvalidValue",
      expected: describe(grammar),
      actual: value,
      detail: exceptionMessage(error),
    }),
  )
}

const printNode = (grammar: AnyGrammar, value: Value, env: Frame | undefined, state: State): Printed => {
  const node = nodeOf(grammar)
  switch (node._tag) {
    case "Literal":
      return Result.succeed(node.value)
    case "Regex": {
      if (!Predicate.isString(value)) return fail({ _tag: "TypeMismatch", expected: "a string", actual: value })
      return matchesWhole(node, value) ? Result.succeed(value) : invalid(`/${node.source}/`, value)
    }
    case "Take": {
      if (state.domain === "bytes" && !Predicate.isUint8Array(value)) return invalid("bytes", value)
      const count = printCount(evaluate(node.count, env), "take count")
      if (Result.isFailure(count)) return Result.fail(count.failure)
      const text = Predicate.isUint8Array(value) && state.domain === "bytes" ? toByteString(value) : value
      if (!Predicate.isString(text)) return fail({ _tag: "TypeMismatch", expected: "a string", actual: value })
      return text.length === count.success
        ? Result.succeed(text)
        : invalid(
          `${count.success} ${state.domain === "bytes" ? "byte" : "character"}${count.success === 1 ? "" : "s"}`,
          value,
        )
    }
    case "Sequence": {
      const local = frame(node.scope, node.steps.length, env)
      const boundOutput = bindOutput(node.output, value, local)
      if (Result.isFailure(boundOutput)) return Result.fail(boundOutput.failure)
      const settled = settleDerived(node, local)
      if (Result.isFailure(settled)) return Result.fail(settled.failure)

      let text = ""
      for (const [slot, step] of node.steps.entries()) {
        const bound = local.values[slot]
        const result = printGrammar(step.grammar, bound === Unbound ? undefined : bound, local, state)
        if (Result.isFailure(result)) {
          const path = step.path ?? []
          return path.reduceRight<Printed>((inner, part) => atPath(part, inner), result)
        }
        text += result.success
      }
      return Result.succeed(text)
    }
    case "Derive":
      return Result.succeed("")
    case "Optional":
      return value === undefined ? Result.succeed("") : printGrammar(node.inner, value, env, state)
    case "Surrounded": {
      const open = printGrammar(node.open, undefined, env, state)
      if (Result.isFailure(open)) return open
      const inner = printGrammar(node.inner, value, env, state)
      if (Result.isFailure(inner)) return inner
      const close = printGrammar(node.close, undefined, env, state)
      return Result.isFailure(close) ? close : Result.succeed(open.success + inner.success + close.success)
    }
    case "Choice": {
      if (node.print._tag === "Tag") return printTagged(node.options, node.print, value, env, state)
      const issues: Array<PrintIssue> = []
      for (const option of node.options) {
        const result = printGrammar(option, value, env, state)
        if (Result.isFailure(result)) {
          issues.push(result.failure)
          continue
        }
        if (node.print._tag === "First") return result
        const issue = roundTripIssue(grammar, value, result.success, env, state.domain)
        if (issue === undefined) return result
        issues.push(
          issue._tag === "RoundTrip"
            ? {
              _tag: "InvalidValue",
              expected: describe(option),
              actual: value,
              detail: describeRoundTrip(issue),
            }
            : issue,
        )
      }
      return fail({ _tag: "NoAlternative", actual: value, issues })
    }
    case "Match": {
      const key = evaluate(node.scrutinee, env)
      if (key === Unbound) return fail({ _tag: "MissingBinding", binding: "match selector" })
      const matchCase = caseFor(node.cases, key)
      if (matchCase === undefined) return invalid(`a match case for ${preview(key)}`, value)
      return printGrammar(matchCase.grammar, value, env, state)
    }
    case "Repeat": {
      const range = repeatRange(node.bounds, env)
      if (Result.isFailure(range)) return Result.fail(range.failure)
      const [min, max] = range.success
      if (!Array.isArray(value)) return fail({ _tag: "TypeMismatch", expected: "an array", actual: value })
      if (value.length < min || value.length > max) {
        const expected = min === max ? `${min}` : max === Infinity ? `at least ${min}` : `${min}..${max}`
        return invalid(`${expected} items`, value.length)
      }
      const separator = printGrammar(node.sep, undefined, env, state)
      if (Result.isFailure(separator)) return separator
      return printItems(node.inner, value, separator.success, env, state)
    }
    case "Transform":
    case "Filter": {
      const encoded = inspect(
        value,
        describe(node.inner),
        () => (node._tag === "Transform" ? node.encode(value) : refine(node, value)),
      )
      if (Result.isFailure(encoded)) return fail(encoded.failure)
      if (Result.isFailure(encoded.success)) return invalid(encoded.success.failure, value)
      return printGrammar(node.inner, encoded.success.success, env, state)
    }
    case "Skip":
      return printGrammar(node.inner, node.printAs, env, state)
    case "Label":
      return printGrammar(node.inner, value, env, state)
    case "Suspend": {
      const values = state.activeFor.get(node) ?? new Set<Value>()
      if (values.has(value)) {
        const where = `suspend${node.name === undefined ? "" : ` ${JSON.stringify(node.name)}`}`
        return invalid("a productive recursive grammar", value, `${where} recursed with the same value`)
      }
      let target: AnyGrammar
      try {
        target = resolve(node)
      } catch (error) {
        return invalid("a valid suspended grammar", value, exceptionMessage(error))
      }
      state.activeFor.set(node, values)
      values.add(value)
      try {
        return printGrammar(target, value, env, state)
      } finally {
        values.delete(value)
        if (values.size === 0) state.activeFor.delete(node)
      }
    }
  }
}

export type OutputOf<D extends Domain> =
    [D] extends [never] ? string
  : [D] extends ["bytes"] ? Uint8Array
  : string

const printUncheckedDomain = <A, D extends Domain>(
  grammar: Grammar<A, D>,
  value: A,
  domain: Domain,
): Result.Result<string, PrintError> =>
  Result.mapError(
    printGrammar(grammar, value, undefined, { domain, activeFor: new Map() }),
    (issue) => new PrintError({ issue }),
  )

const printDomain = <A, D extends Domain>(
  grammar: Grammar<A, D>,
  value: A,
  domain: Domain,
): Result.Result<string, PrintError> =>
  Result.flatMap(printUncheckedDomain(grammar, value, domain), (printed) => {
    const issue = roundTripIssue(grammar, value, printed, undefined, domain)
    return issue === undefined ? Result.succeed(printed) : Result.fail(new PrintError({ issue }))
  })

const toOutput = <D extends Domain>(
  domain: Domain,
  value: Value,
  printed: Result.Result<string, PrintError>,
): Result.Result<OutputOf<D>, PrintError> =>
  // SAFETY: the domain is bytes exactly when D is bytes, and neutral grammars print text.
  (domain === "text" ? printed : Result.flatMap(printed, (binary) =>
    nonByte.test(binary)
      ? Result.fail(
        new PrintError({ issue: { _tag: "InvalidValue", expected: "only bytes to be printed", actual: value } }),
      )
      : Result.succeed(fromByteString(binary)))) as Result.Result<OutputOf<D>, PrintError>

/** Prints text or bytes, then checks that the output parses back to the value. A neutral grammar prints text. */
export const print = <A, D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  value: A,
): Result.Result<OutputOf<D>, PrintError> => {
  const domain = domainOf(grammar) ?? "text"
  return toOutput(domain, value, printDomain(grammar, value, domain))
}

export const printUnchecked = <A, D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  value: A,
): Result.Result<OutputOf<D>, PrintError> => {
  const domain = domainOf(grammar) ?? "text"
  return toOutput(domain, value, printUncheckedDomain(grammar, value, domain))
}
