/**
 * Batch key = sha256 of the sorted messageIds joined by "\n" (doc 07 s3).
 * NEVER change this formula: a change breaks dedupe of retries (doc 07 s7).
 * Default sort() is UTF-16 code-unit order, same as packages/spec/scripts/validate.mjs.
 * Duplicates inside one batch are kept.
 */
export async function computeBatchKey(messageIds: string[]): Promise<{ key: string; hex: string }> {
  const text = [...messageIds].sort().join('\n')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return { key: `sha256:${hex}`, hex }
}
