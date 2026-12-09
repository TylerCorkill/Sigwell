/**
 * distinctIdHash (doc 07 s4): 'h1:' + first 8 bytes (16 hex chars) of HMAC-SHA256(secret, id).
 * `h1` = hash version 1. The per-project secret keeps AE points free of raw ids; the secret is
 * never logged or returned.
 */
const SECRET_HEX = /^[0-9a-f]{64}$/

interface CachedHmacKey {
  secretHex: string
  key: Promise<CryptoKey>
}

const keys = new Map<string, CachedHmacKey>()

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

/** Imports (once per project and secret) the HMAC key. Rejects when `secretHex` is malformed. */
export function getHmacKey(projectId: string, secretHex: string): Promise<CryptoKey> {
  const hit = keys.get(projectId)
  if (hit && hit.secretHex === secretHex) return hit.key
  const key = SECRET_HEX.test(secretHex)
    ? crypto.subtle.importKey(
        'raw',
        hexToBytes(secretHex),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      )
    : Promise.reject(new Error('hmac secret must be 64 lowercase hex chars'))
  const entry = { secretHex, key }
  keys.set(projectId, entry)
  // Do not keep failed imports: a fixed secret must be retried.
  key.catch(() => {
    if (keys.get(projectId) === entry) keys.delete(projectId)
  })
  return key
}

export async function hashWithKey(key: CryptoKey, id: string): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(id)))
  let hex = ''
  for (let i = 0; i < 8; i++) hex += sig[i]!.toString(16).padStart(2, '0')
  return 'h1:' + hex
}

export async function distinctIdHash(
  projectId: string,
  secretHex: string,
  id: string,
): Promise<string> {
  return hashWithKey(await getHmacKey(projectId, secretHex), id)
}

export function clearHmacKeyCache(): void {
  keys.clear()
}
