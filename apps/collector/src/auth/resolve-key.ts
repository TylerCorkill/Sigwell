const HEADER_KEY = /^(wk|sk)_(live|test)_[A-Za-z0-9]{16,64}$/
const BODY_KEY = /^wk_(live|test)_[A-Za-z0-9]{16,64}$/

function keyFromBasic(header: string): string | null {
  const m = /^basic +(\S+)$/i.exec(header.trim())
  if (!m) return null
  let b64 = m[1]
  while (b64.length % 4 !== 0) b64 += '='
  let decoded: string
  try {
    decoded = atob(b64)
  } catch {
    return null
  }
  const i = decoded.indexOf(':')
  const key = i === -1 ? decoded : decoded.slice(0, i)
  return key === '' ? null : key
}

/**
 * Extracts the write key candidate. The Authorization header wins over `body.writeKey`.
 * Returns null for every 401 case (missing, bad scheme/base64, bad format).
 * Format is checked here, before any D1 hit.
 */
export function resolveKey(
  authorization: string | null,
  body: Record<string, unknown>,
): string | null {
  if (authorization !== null) {
    const key = keyFromBasic(authorization)
    return key !== null && HEADER_KEY.test(key) ? key : null
  }
  if (typeof body.writeKey === 'string') return BODY_KEY.test(body.writeKey) ? body.writeKey : null
  return null
}
