import { Effect, flow, Schema, SchemaIssue, SchemaTransformation } from "effect"

import { type Domain, domainOf, type Grammar, type Unmixed } from "../core.ts"
import { formatIssue, type PrintIssue } from "../errors.ts"
import { parse } from "../parse.ts"
import { print } from "../print.ts"
import { valueSchema } from "./derive.ts"

export interface CodecOptions {
  readonly identifier?: string
  /** Skips the whole-value round-trip check when encoding. Defaults to true. */
  readonly verify?: boolean
}

const toSchemaIssue = (issue: PrintIssue): SchemaIssue.Issue =>
  issue._tag === "AtPath"
    ? new SchemaIssue.Pointer([issue.path], toSchemaIssue(issue.issue))
    : new SchemaIssue.InvalidValue({ message: formatIssue(issue) })

type Source<D extends Domain> =
    [D] extends [never] ? typeof Schema.String
  : [D] extends ["bytes"] ? typeof Schema.Uint8Array
  : typeof Schema.String

const adapt = <S extends Schema.Top, A extends S["Encoded"], D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  source: Schema.Top,
  target: S,
  options: CodecOptions | undefined,
) =>
  source.pipe(
    Schema.decodeTo(
      target,
      SchemaTransformation.transformOrFail<S["Encoded"], any>({
        decode: flow(
          (input) => parse(grammar, input),
          Effect.fromResult,
          Effect.mapError(({ message }) => new SchemaIssue.InvalidValue({ message })),
        ),
        encode: flow(
          // SAFETY: the target schema encodes to A.
          (value) => print(grammar, value as A, { verify: options?.verify }),
          Effect.fromResult,
          Effect.mapError(({ issue }) => toSchemaIssue(issue)),
        ),
      }),
    ),
    Schema.annotate({ identifier: options?.identifier }),
  )

/** Derives the value schema from the grammar; every transform on the way must declare `to`. */
export function codec<A, D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  options?: CodecOptions,
): Schema.Codec<A, Schema.Schema.Type<Source<D>>>
/** Decodes parsed values through an explicit target schema, with its transformations and services. */
export function codec<S extends Schema.Top, A extends S["Encoded"], D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  target: S,
  options?: CodecOptions,
): Schema.decodeTo<S, Source<D>>
export function codec<A, D extends Domain>(
  grammar: Grammar<A, D> & Unmixed<D>,
  targetOrOptions?: Schema.Top | CodecOptions,
  options?: CodecOptions,
): Schema.Top {
  const domain = domainOf(grammar) ?? "text"
  const source = domain === "bytes" ? Schema.Uint8Array : Schema.String
  if (Schema.isSchema(targetOrOptions)) return adapt(grammar, source, targetOrOptions, options)
  // SAFETY: the derived schema's type is A. It checks structure, not printability, so it can accept more than parses.
  const target = valueSchema(grammar, domain) as Schema.Codec<A>
  return adapt(grammar, source, target, targetOrOptions)
}
