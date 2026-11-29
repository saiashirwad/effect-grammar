import { Effect, Schema, SchemaIssue, SchemaTransformation } from "effect"

import { countExpr, label, transform, via } from "./combinators.ts"
import { type Grammar as CoreGrammar, make, type Ref } from "./core.ts"
import { fromByteString, hex, toByteString } from "./internal/bytes.ts"

type Grammar<A> = CoreGrammar<A, "bytes">

export { hex } from "./internal/bytes.ts"

const isWidth = (size: number): boolean => Number.isInteger(size) && size >= 1 && size <= 53

const uintType = (bits: number) => Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 ** bits - 1 }))

const intType = (bits: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: -(2 ** (bits - 1)), maximum: 2 ** (bits - 1) - 1 }))

const uint64Type = Schema.BigInt.check(Schema.isBetweenBigInt({ minimum: 0n, maximum: 2n ** 64n - 1n }))

const int64Type = Schema.BigInt.check(Schema.isBetweenBigInt({ minimum: -(2n ** 63n), maximum: 2n ** 63n - 1n }))

const byteType = uintType(8)

const bitType = Schema.Literals([0, 1])

export const bytes = (count: Ref<number> | number): Grammar<Uint8Array> =>
  make({ _tag: "Take", count: countExpr(count, "bytes"), domain: "bytes" })

export const literal = (...values: ReadonlyArray<number>): Grammar<void> => {
  if (values.some((value) => !Schema.is(byteType)(value))) {
    throw new RangeError(`literal: expected bytes, got ${values.join(", ")}`)
  }
  const name = values.map((value) => `0x${hex(Uint8Array.of(value))}`).join(" ")
  return make<void, "bytes">({ _tag: "Literal", value: toByteString(Uint8Array.from(values)), domain: "bytes" }).pipe(
    label(name),
  )
}

const asciiType = Schema.String.check(
  Schema.makeFilter((value) => /^[\0-\x7f]*$/.test(value), { expected: "ascii" }),
)

export const ascii = (inner: Grammar<Uint8Array>): Grammar<string> =>
  inner.pipe(transform<Uint8Array, string>({ to: asciiType, decode: toByteString, encode: fromByteString }))

const invalid = (message: string) => Effect.fail(new SchemaIssue.InvalidValue({ message }))

const utf8Codec = Schema.Uint8Array.pipe(
  Schema.decodeTo(
    Schema.String.check(
      Schema.makeFilter((value) => value.isWellFormed(), { expected: "a string without lone surrogates" }),
    ),
    SchemaTransformation.transformOrFail({
      decode: (value) => {
        try {
          return Effect.succeed(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value))
        } catch {
          return invalid("valid UTF-8")
        }
      },
      encode: (value) => Effect.succeed(new TextEncoder().encode(value)),
    }),
  ),
)

export const utf8 = (inner: Grammar<Uint8Array>): Grammar<string> => inner.pipe(via(utf8Codec))

const word = (
  size: number,
  name: string,
  littleEndian = false,
  to: Schema.Schema<bigint> = Schema.BigInt,
): Grammar<bigint> =>
  bytes(size).pipe(
    label(name),
    transform({
      to,
      decode: (input) =>
        (littleEndian ? input.toReversed() : input).reduce((value, byte) => (value << 8n) | BigInt(byte), 0n),
      encode: (value) => {
        const output = Uint8Array.from({ length: size }, (_, index) =>
          Number(BigInt.asUintN(8, value >> BigInt(8 * (size - 1 - index)))))
        return littleEndian ? output.reverse() : output
      },
    }),
  )

const uint = (size: number, name: string, littleEndian = false): Grammar<number> =>
  word(size, name, littleEndian).pipe(
    transform({ to: uintType(8 * size), decode: Number, encode: BigInt }),
  )

const int = (size: number, name: string, littleEndian = false): Grammar<number> =>
  word(size, name, littleEndian).pipe(
    transform({ to: intType(8 * size), decode: (value) => Number(BigInt.asIntN(8 * size, value)), encode: BigInt }),
  )

export const uint8 = uint(1, "uint8")
export const uint16 = uint(2, "uint16")
export const uint32 = uint(4, "uint32")
export const uint16le = uint(2, "uint16le", true)
export const uint32le = uint(4, "uint32le", true)

export const int8 = int(1, "int8")
export const int16 = int(2, "int16")
export const int32 = int(4, "int32")
export const int16le = int(2, "int16le", true)
export const int32le = int(4, "int32le", true)

const uint64Of = (name: string, littleEndian = false): Grammar<bigint> => word(8, name, littleEndian, uint64Type)

const int64Of = (name: string, littleEndian = false): Grammar<bigint> =>
  word(8, name, littleEndian).pipe(
    transform({ to: int64Type, decode: (value) => BigInt.asIntN(64, value), encode: (value: bigint) => value }),
  )

export const uint64 = uint64Of("uint64")
export const uint64le = uint64Of("uint64le", true)
export const int64 = int64Of("int64")
export const int64le = int64Of("int64le", true)

const float = (size: 4 | 8, name: string, littleEndian = false): Grammar<number> => {
  const scratch = new DataView(new ArrayBuffer(size))
  return bytes(size).pipe(
    label(name),
    transform({
      to: size === 4
        // oxlint-disable-next-line effecttsgo/schema-number -- IEEE floats include NaN and the infinities.
        ? Schema.Number.check(Schema.makeFilter((value) => Object.is(Math.fround(value), value), { expected: name }))
        // oxlint-disable-next-line effecttsgo/schema-number -- IEEE floats include NaN and the infinities.
        : Schema.Number,
      decode: (input) => {
        input.forEach((byte, index) => scratch.setUint8(index, byte))
        return size === 4 ? scratch.getFloat32(0, littleEndian) : scratch.getFloat64(0, littleEndian)
      },
      encode: (value) => {
        if (size === 4) scratch.setFloat32(0, value, littleEndian)
        else scratch.setFloat64(0, value, littleEndian)
        return Uint8Array.from({ length: size }, (_, index) => scratch.getUint8(index))
      },
    }),
  )
}

export const float32 = float(4, "float32")
export const float64 = float(8, "float64")
export const float32le = float(4, "float32le", true)
export const float64le = float(8, "float64le", true)

const leb128 = (name: string): Grammar<string> =>
  make<string, "bytes">({ _tag: "Regex", source: /[\x80-\xff]*[\0-\x7f]/.source, flags: "", domain: "bytes" }).pipe(
    label(name),
  )

const fromLeb128 = (binary: string): number => {
  let value = 0
  for (let index = binary.length - 1; index >= 0; index--) {
    value = value * 128 + (binary.charCodeAt(index) & 0x7f)
  }
  return value
}

const toLeb128 = (value: number): string => {
  let binary = ""
  let rest = value
  while (rest >= 128) {
    binary += String.fromCharCode((rest % 128) | 0x80)
    rest = Math.floor(rest / 128)
  }
  return binary + String.fromCharCode(rest)
}

const varuintCodec = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    SchemaTransformation.transformOrFail({
      decode: (binary) => {
        const value = fromLeb128(binary)
        return Number.isSafeInteger(value) ? Effect.succeed(value) : invalid("a varuint within the safe integer range")
      },
      encode: (value) => Effect.succeed(toLeb128(value)),
    }),
  ),
)

export const varuint = leb128("varuint").pipe(via(varuintCodec))

const varintCodec = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Int.check(Schema.isBetween({ minimum: -(2 ** 52), maximum: 2 ** 52 - 1 })),
    SchemaTransformation.transformOrFail({
      decode: (binary) => {
        const value = fromLeb128(binary)
        return Number.isSafeInteger(value)
          ? Effect.succeed(value % 2 === 0 ? value / 2 : -(value + 1) / 2)
          : invalid("a varint from -(2 ** 52) to 2 ** 52 - 1")
      },
      encode: (value) => Effect.succeed(toLeb128(value < 0 ? -2 * value - 1 : 2 * value)),
    }),
  ),
)

export const varint = leb128("varint").pipe(via(varintCodec))

export type BitLayout = Readonly<Record<string, number>>

export type Bits<Layout extends BitLayout> = {
  readonly [K in keyof Layout]: Layout[K] extends 1 ? 0 | 1 : number
}

export const bits = <const Layout extends BitLayout>(layout: Layout): Grammar<Bits<Layout>> => {
  const fields = Object.entries(layout)
  const name = fields.map(([key, size]) => `${key}:${size}`).join(" ")
  const width = fields.reduce((total, [, size]) => total + size, 0)
  if (width % 8 !== 0 || fields.some(([key, size]) => /^\d+$/.test(key) || !isWidth(size))) {
    throw new RangeError(
      `bits: expected non-integer field names, widths of 1 to 53 bits, and a whole number of bytes, got ${name}`,
    )
  }
  let shift = BigInt(width)
  const slots = fields.map(([key, size]) => ({ key, size, shift: shift -= BigInt(size) }))
  // SAFETY: the struct has exactly the layout's keys, each a bit or an unsigned integer of its width.
  const to = Schema.Struct(
    Object.fromEntries(fields.map(([key, size]) => [key, size === 1 ? bitType : uintType(size)])),
  ).annotate({ parseOptions: { onExcessProperty: "error" } }) as Schema.Schema<Bits<Layout>>

  return word(width / 8, name).pipe(
    transform({
      to,
      // SAFETY: slots holds every key of the layout, each within its declared width.
      decode: (value) =>
        Object.fromEntries(
          slots.map(({ key, size, shift }) => [key, Number(BigInt.asUintN(size, value >> shift))]),
        ) as Bits<Layout>,
      encode: (value) => slots.reduce((packed, { key, shift }) => packed | (BigInt(value[key]!) << shift), 0n),
    }),
  )
}
