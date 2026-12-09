const HEX = '0123456789abcdef'

function toHex(bytes: Uint8Array): string {
  let out = ''
  for (const b of bytes) out += HEX[b >> 4] + HEX[b & 15]
  return out
}

/** Lowercase hex SHA-256 of the UTF-8 bytes of `s`. The one hash function for API keys. */
export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return toHex(new Uint8Array(digest))
}

/** `bytes` random bytes as lowercase hex (`randomHex(32)` for `projects.hmac_secret`). */
export function randomHex(bytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)))
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/** `len` random chars from [A-Za-z0-9], rejection sampling (no modulo bias). */
export function randomBase62(len: number): string {
  let out = ''
  while (out.length < len) {
    const buf = crypto.getRandomValues(new Uint8Array(len * 2))
    for (const b of buf) {
      if (b < 248 && out.length < len) out += BASE62[b % 62] // 248 = 62 * 4
    }
  }
  return out
}
