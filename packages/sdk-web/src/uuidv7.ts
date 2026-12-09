const HEX: string[] = Array.from({ length: 256 }, (_, i) => (i + 256).toString(16).slice(1))

function fmt(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < 16; i++)
    s += (i === 4 || i === 6 || i === 8 || i === 10 ? '-' : '') + HEX[b[i]]
  return s
}

/** UUIDv7: 48-bit Unix ms, version 7, variant 10, random rest. Lowercase, hyphenated. */
export function uuidv7(now: number = Date.now()): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  const hi = Math.floor(now / 2 ** 32)
  b[0] = hi >>> 8
  b[1] = hi
  b[2] = now >>> 24
  b[3] = now >>> 16
  b[4] = now >>> 8
  b[5] = now
  b[6] = (b[6] & 0x0f) | 0x70
  b[8] = (b[8] & 0x3f) | 0x80
  return fmt(b)
}

/** v4 UUID; crypto.randomUUID when present (secure contexts only), else from getRandomValues. */
export function uuidv4(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  return fmt(b)
}
