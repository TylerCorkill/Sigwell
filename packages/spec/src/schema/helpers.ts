// Small constructors that keep the emitted JSON identical to the legacy
// hand-written schemas (`{ "const": x }` and `{ "enum": [...] }` without a
// `type` keyword) while still compiling with the TypeBox 0.34 compiler.
import {
  Type,
  type ObjectOptions,
  type SchemaOptions,
  type TLiteral,
  type TLiteralValue,
  type TUnion,
  type TUnsafe,
} from '@sinclair/typebox'
import { markEnum } from './ref'

/** `{ "const": value }`. Type.Literal also adds `type`; the compiler ignores it, JSON doesn't need it. */
export function Const<T extends TLiteralValue>(value: T, options?: SchemaOptions): TLiteral<T> {
  const schema = Type.Literal(value, options)
  delete (schema as { type?: string }).type
  return schema
}

/** `{ "enum": [...] }`. Compiled as a union of consts, emitted as `enum`. */
export function Enum<const T extends readonly string[]>(
  values: T,
  options?: SchemaOptions,
): TUnion<TLiteral<T[number]>[]> {
  const members = values.map((v) => Const(v))
  return markEnum(Type.Union(members, options), values) as unknown as TUnion<TLiteral<T[number]>[]>
}

/**
 * An open `{ "type": "object", ... }` whose static type is the hand-written
 * `T`. Unsafe keeps the inner `[Kind]` (Object), so it still compiles.
 */
export function Loose<T>(options: ObjectOptions = {}): TUnsafe<T> {
  return Type.Unsafe<T>(Type.Object({}, options))
}
