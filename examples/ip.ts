import { Console, Effect, Schema, SchemaIssue } from "effect"

import * as Grammar from "../src/index.ts"
import { ip } from "./grammars/ip.ts"

const Ip = Grammar.codec(ip, { identifier: "IpAddress" })

const decode = Schema.decodeEffect(Ip)
const encode = Schema.encodeEffect(Ip)
const formatIssue = SchemaIssue.makeFormatterDefault()

const samples = ["192.168.1.1", "10.0.300.7", "192.168.1", "not-an-ip"]

const check = (source: string) =>
  decode(source).pipe(
    Effect.match({
      onSuccess: (value) => `${source}  →  ${value.join(".")}`,
      onFailure: (err) => `${source}  →  ${formatIssue(err.issue)}`,
    }),
    Effect.flatMap(Console.log),
  )

Effect.gen(function*() {
  yield* Effect.forEach(samples, check, { discard: true })
  const encoded = yield* encode([10, 0, 0, 1])
  yield* Console.log(`\nencode [10,0,0,1]  →  ${encoded}`)
}).pipe(Effect.runSync)
