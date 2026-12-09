// Hand-written checks for JSON Schema keywords the TypeBox 0.34 compiler does
// not enforce. They are emitted into schema/*.json (so ajv and non-TS consumers
// enforce them) and enforced here for the compiled validators.
//
// Known unenforced keywords:
//   - wire-event top-level `allOf: [{ anyOf: [{required:[anonymousId]},{required:[userId]}] }]`
//     -> hasIdentity()
//   - `propertyNames: { minLength: 1, maxLength: 255 }` on common `properties` / `traits`
//     -> propertyNamesOk()
// Found while porting: none else. (`uniqueItems`, `pattern`, `format`,
// `maxProperties`, `exclusiveMinimum`, `additionalProperties` schemas and
// `const` are enforced by the compiler; `examples`/`default`/`description` are
// annotations.)

/** True if `anonymousId` or `userId` is present (key exists with any value). */
export function hasIdentity(ev: object): boolean {
  return 'anonymousId' in ev || 'userId' in ev
}

const escapePointer = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1')

/**
 * Checks only the top-level keys of one object. Returns the JSON Pointer of the
 * first key with length 0 or > 255, else null.
 */
export function propertyNamesOk(obj: object, basePath: string): { path: string } | null {
  for (const key of Object.keys(obj)) {
    if (key.length === 0 || key.length > 255) {
      return { path: `${basePath}/${escapePointer(key)}` }
    }
  }
  return null
}
