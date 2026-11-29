import { Console, Effect, Schema, SchemaIssue } from "effect"

import * as B from "../src/binary.ts"
import * as G from "../src/index.ts"

const flags = B.bits({ qr: 1, opcode: 4, aa: 1, tc: 1, rd: 1, ra: 1, z: 3, rcode: 4 })

// The raw 12-byte header, counts included.
const header = G.gen(function*() {
  const id = yield* B.uint16
  const bits = yield* flags
  const qdcount = yield* B.uint16
  const ancount = yield* B.uint16
  const nscount = yield* B.uint16
  const arcount = yield* B.uint16
  return { id, flags: bits, qdcount, ancount, nscount, arcount }
})

const label = G.filter(B.uint8, (length) => length >= 1 && length <= 63, "label length").pipe(
  G.lengthPrefixed,
  B.ascii,
)

const question = G.struct({
  qname: label.pipe(G.many(), G.suffix(B.literal(0))),
  qtype: B.uint16,
  qclass: B.uint16,
})

// qdcount sits before ancount, nscount and arcount, so no length prefix can own it. It is derived
// from the question list, and the value carries no count.
const query = G.gen(function*() {
  const id = yield* B.uint16
  const bits = yield* flags
  const qdcount = yield* B.uint16
  const ancount = yield* B.uint16
  const nscount = yield* B.uint16
  const arcount = yield* B.uint16
  const questions = yield* question.pipe(G.repeat(qdcount))
  yield* G.derive(qdcount, questions, (all) => all.length)
  return { header: { id, flags: bits, ancount, nscount, arcount }, questions }
})

export const HeaderFromUint8Array = G.codec(header, { identifier: "DnsHeader" })
export const QueryFromUint8Array = G.codec(query, { identifier: "DnsQuery" })

const formatIssue = SchemaIssue.makeFormatterDefault()

const report = (title: string) => <A, R>(effect: Effect.Effect<A, Schema.SchemaError, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.flatMap((error) => Console.log(`${title}  →  ${formatIssue(error.issue)}`)),
  )

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const packet = Uint8Array.from([
  0xbe,
  0xef,
  0x01,
  0x20,
  0x00,
  0x01,
  0x00,
  0x00,
  0x00,
  0x00,
  0x00,
  0x00,
  0x07,
  0x65,
  0x78,
  0x61,
  0x6d,
  0x70,
  0x6c,
  0x65,
  0x03,
  0x63,
  0x6f,
  0x6d,
  0x00,
  0x00,
  0x01,
  0x00,
  0x01,
])

Effect.gen(function*() {
  const head = yield* Schema.decodeEffect(HeaderFromUint8Array)(packet.slice(0, 12))
  yield* Console.log(`header  ${yield* toJson(head)}`)

  const decoded = yield* Schema.decodeEffect(QueryFromUint8Array)(packet)
  yield* Console.log(`query   ${yield* toJson(decoded.questions)}`)

  const encoded = yield* Schema.encodeEffect(QueryFromUint8Array)(decoded)
  yield* Console.log(`encode  ${B.hex(encoded)}\n`)

  const twoQuestions = yield* Schema.encodeEffect(QueryFromUint8Array)({
    ...decoded,
    questions: [...decoded.questions, ...decoded.questions],
  })
  yield* Console.log(`two     qdcount ${twoQuestions[5]}`)

  yield* Schema.decodeEffect(QueryFromUint8Array)(packet.with(5, 2)).pipe(report("qdcount 2, one question"))

  yield* Schema.decodeEffect(HeaderFromUint8Array)(packet.slice(0, 7)).pipe(report("7-byte header"))

  yield* Schema.decodeEffect(QueryFromUint8Array)(packet.with(12, 0x40)).pipe(report("label length 64"))
}).pipe(Effect.runSync)
