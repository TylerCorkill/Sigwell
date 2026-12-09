export type IdPrefix = 'prj' | 'key' | 'inv' | 'aud' | 'del' | 'dsh' | 'qry' | 'pp'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** 26-char ULID: 48-bit ms timestamp (10 chars) + 80 random bits (16 chars), Crockford base32. */
function ulid(now: number = Date.now()): string {
  let time = ''
  let t = now
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time
    t = Math.floor(t / 32)
  }
  const bytes = crypto.getRandomValues(new Uint8Array(10))
  let bits = 0
  let acc = 0
  let rand = ''
  for (const b of bytes) {
    acc = (acc << 8) | b
    bits += 8
    while (bits >= 5) {
      rand += CROCKFORD[(acc >> (bits - 5)) & 31]
      bits -= 5
    }
    acc &= (1 << bits) - 1
  }
  return time + rand
}

/** `<prefix>_<ULID>`, e.g. `prj_01JEXW3K8P5Q2R7T9V4M6N8B1C`. */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`
}
