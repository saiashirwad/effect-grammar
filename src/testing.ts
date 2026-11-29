import { Equal, Predicate, Result } from "effect"
import * as FastCheck from "effect/testing/FastCheck"

import type { Domain, Grammar, Unmixed } from "./core.ts"
import { type ParseError, preview, type PrintError } from "./errors.ts"
import { hex } from "./internal/bytes.ts"
import { type InputOf, parse } from "./parse.ts"
import { type OutputOf, print } from "./print.ts"

const lawError = (message: string): Error => new Error(`grammar law: ${message}`)

/** What a grammar prints and parses: a string or bytes, by domain. */
type Input = string | Uint8Array

// SAFETY: the grammar's own domain decides which input it accepts.
const parseAny = parse as <A>(grammar: Grammar<A, Domain>, input: Input) => Result.Result<A, ParseError>

// SAFETY: the grammar's own domain decides which output it prints.
const printAny = print as <A>(
  grammar: Grammar<A, Domain>,
  value: A,
  options: { readonly verify: boolean },
) => Result.Result<Input, PrintError>

const run = { parse: parseAny, print: printAny }

const show = (input: Input): string => Predicate.isString(input) ? JSON.stringify(input) : `hex[${hex(input)}]`

const equals = (left: Input, right: Input): boolean =>
  Predicate.isString(left) || Predicate.isString(right)
    ? left === right
    : left.length === right.length && left.every((byte, index) => byte === right[index])

export const assertPrintParse = <A, D extends Domain>(grammar: Grammar<A, D> & Unmixed<D>, value: NoInfer<A>): void => {
  const printed = run.print(grammar, value, { verify: false })
  if (Result.isFailure(printed)) {
    throw lawError(`parse(print(value)) = value fails: ${printed.failure.message}`)
  }
  const parsed = run.parse(grammar, printed.success)
  if (Result.isFailure(parsed)) {
    throw lawError(
      `parse(print(value)) = value fails: ${show(printed.success)} does not parse: ${parsed.failure.message}`,
    )
  }
  if (!Equal.equals(parsed.success, value)) {
    throw lawError(
      `parse(print(value)) = value fails: ${show(printed.success)} reads back as ${preview(parsed.success)}, expected ${
        preview(value)
      }`,
    )
  }
}

const assertCanonical = <A, D extends Domain>(grammar: Grammar<A, D>, input: Input, value: A): Input => {
  // Check the round trip here so failures retain canonicalization-specific context.
  const canonical = run.print(grammar, value, { verify: false })
  if (Result.isFailure(canonical)) {
    throw lawError(
      `print(parse(input)) failed\n  input:  ${show(input)}\n  parsed: ${
        preview(value)
      }\n  error:  ${canonical.failure.message}`,
    )
  }
  const reparsed = run.parse(grammar, canonical.success)
  if (Result.isFailure(reparsed)) {
    throw lawError(
      `the canonical input does not parse\n  input:     ${show(input)}\n  canonical: ${
        show(canonical.success)
      }\n  error:     ${reparsed.failure.message}`,
    )
  }
  if (!Equal.equals(reparsed.success, value)) {
    throw lawError(
      `canonicalization changed the value\n  input:     ${show(input)}\n  canonical: ${
        show(canonical.success)
      }\n  before:    ${preview(value)}\n  after:     ${preview(reparsed.success)}`,
    )
  }
  const again = run.print(grammar, reparsed.success, { verify: false })
  if (Result.isFailure(again) || !equals(again.success, canonical.success)) {
    throw lawError(
      `canonicalization is not idempotent\n  once:  ${show(canonical.success)}\n  twice: ${
        Result.isFailure(again) ? again.failure.message : show(again.success)
      }`,
    )
  }
  return canonical.success
}

export const assertParsePrintCanonical = <A, D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  input: InputOf<D>,
): OutputOf<D> => {
  // SAFETY: InputOf<D> and OutputOf<D> are string or Uint8Array, as the grammar's domain decides.
  const raw = input as Input
  const parsed = run.parse(grammar, raw)
  if (Result.isFailure(parsed)) {
    throw lawError(`parse failed for ${show(raw)}: ${parsed.failure.message}`)
  }
  // SAFETY: the canonical output has the grammar's output type.
  return assertCanonical(grammar, raw, parsed.success) as OutputOf<D>
}

export const checkPrintParse = <A, D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  arbitrary: FastCheck.Arbitrary<A>,
  params?: FastCheck.Parameters<[A]>,
): void => {
  FastCheck.assert(
    FastCheck.property(arbitrary, (value) => assertPrintParse(grammar, value)),
    params,
  )
}

export const checkCanonicalization = <A, D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  arbitraryInput: FastCheck.Arbitrary<InputOf<D>>,
  params?: FastCheck.Parameters<[InputOf<D>]>,
): void => {
  FastCheck.assert(
    FastCheck.property(arbitraryInput, (raw) => {
      // SAFETY: InputOf<D> is string or Uint8Array.
      const input = raw as Input
      const parsed = run.parse(grammar, input)
      if (Result.isFailure(parsed)) return FastCheck.pre(false)
      assertCanonical(grammar, input, parsed.success)
    }),
    params,
  )
}
