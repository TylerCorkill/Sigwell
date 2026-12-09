// Cross-file and same-file `$ref` support for the JSON emitter, plus the `enum`
// marker.
//
// The validator compiler always sees the full inline schema. The JSON emitter
// (scripts/build.ts) instead writes `{ "$ref": pointer, ...overrides }` for
// every node produced by ref(), so the published JSON keeps its `$ref`s.
//
// Deviation from "module-level WeakMap": Type.Optional() and Type.Object()
// clone their children, which loses object identity, so the record lives in a
// symbol-keyed property instead (TypeBox's CloneType copies symbol keys).
import { CloneType, type TSchema } from '@sinclair/typebox'

export const EMIT = Symbol('pulse.emit')

export type EmitInfo =
  | { kind: 'ref'; pointer: string; overrides: { description?: string } }
  | { kind: 'enum'; values: readonly string[] }

/** What the emitter should do with this node, if anything special. */
export function emitInfo(node: object): EmitInfo | undefined {
  return (node as { [EMIT]?: EmitInfo })[EMIT]
}

function mark<T extends TSchema>(schema: T, info: EmitInfo): T {
  Object.defineProperty(schema, EMIT, { value: info, enumerable: true, configurable: true })
  return schema
}

/**
 * Inline `target` for validation but emit `{ $ref: pointer }` (plus an optional
 * description override, the only sibling of `$ref` in our schemas) in JSON.
 */
export function ref<T extends TSchema>(
  target: T,
  pointer: string,
  overrides: { description?: string } = {},
): T {
  const clone = Object.assign(CloneType(target), overrides)
  return mark(clone, { kind: 'ref', pointer, overrides })
}

/** Marks a node so the emitter writes `{ ...options, enum: values }`. */
export function markEnum<T extends TSchema>(schema: T, values: readonly string[]): T {
  return mark(schema, { kind: 'enum', values })
}
