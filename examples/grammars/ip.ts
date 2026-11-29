import { Schema } from "effect"

import * as Grammar from "../../src/index.ts"

export const octet = Grammar.regex(/\d{1,3}/, "octet").pipe(
  Grammar.transform({
    to: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })),
    decode: Number,
    encode: String,
  }),
)

export const ip = Grammar.tuple(
  octet,
  octet.pipe(Grammar.prefix(".")),
  octet.pipe(Grammar.prefix(".")),
  octet.pipe(Grammar.prefix(".")),
)
