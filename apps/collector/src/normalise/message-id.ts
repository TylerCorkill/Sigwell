import { sha256Hex } from '@analytics/db'

/** JSON.stringify with object keys sorted recursively; arrays keep their order. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (typeof v === 'object' && v !== null) {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(v).sort()) {
      // defineProperty: a "__proto__" key from JSON.parse must stay an own property.
      Object.defineProperty(out, k, {
        value: sortKeys((v as Record<string, unknown>)[k]),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    return out
  }
  return v
}

/**
 * `drv_` + first 32 hex chars of sha256 over the item (any `messageId` key removed).
 * The batch context is not included, so a retry in another batch derives the same id.
 */
export async function deriveMessageId(item: unknown): Promise<string> {
  let subject = item
  if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
    const rest = { ...(item as Record<string, unknown>) }
    delete rest.messageId
    subject = rest
  }
  return 'drv_' + (await sha256Hex(stableStringify(subject))).slice(0, 32)
}
