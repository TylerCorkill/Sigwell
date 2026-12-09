/** NULL means "any" and parses to []. Throws on invalid JSON, non-arrays or non-string items. */
export function parseJsonArray(s: string | null): string[] {
  if (s === null) return []
  let v: unknown
  try {
    v = JSON.parse(s)
  } catch {
    throw new Error('invalid JSON array')
  }
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    throw new Error('invalid JSON array')
  }
  return v as string[]
}

/** `null` or `[]` become `null`, the canonical "any". */
export function toJsonArray(a: string[] | null): string | null {
  if (a === null || a.length === 0) return null
  return JSON.stringify(a)
}
