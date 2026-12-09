export interface UaInfo {
  browser?: string
  browserVersion?: string
  os?: string
  osVersion?: string
  deviceType: string
  isBot: boolean
}

export interface UaResult {
  ua: UaInfo
  botSuspected: boolean
}

const BOT_RE =
  /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|curl|wget|python-requests|axios|node-fetch/i

/** "142.0.0.0" -> "142.0", "17_4_1" -> "17.4", "19" -> "19.0". */
export function majorMinor(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const parts = raw.split(/[._]/)
  if (!/^\d+$/.test(parts[0] ?? '')) return undefined
  const minor = /^\d+$/.test(parts[1] ?? '') ? parts[1] : '0'
  return `${parts[0]}.${minor}`
}

const V = '([\\d._]+)'
const BROWSERS: [string, RegExp][] = [
  ['Edge', new RegExp(`Edg(?:e|A|iOS)?/${V}`)],
  ['Opera', new RegExp(`(?:OPR/|Opera[/ ])${V}`)],
  ['Samsung Internet', new RegExp(`SamsungBrowser/${V}`)],
  ['Firefox', new RegExp(`(?:Firefox|FxiOS)/${V}`)],
  ['Chrome', new RegExp(`(?:CriOS|Chrome)/${V}`)],
  ['Safari', new RegExp(`Version/${V}.*Safari/`)],
]

const OSES: [string, RegExp][] = [
  ['Windows', new RegExp(`Windows NT ${V}`)],
  ['iOS', new RegExp(`(?:iPhone|iPod).*?OS ${V}`)],
  ['iPadOS', new RegExp(`iPad.*?OS ${V}`)],
  ['macOS', new RegExp(`Mac OS X ${V}`)],
  ['Android', new RegExp(`Android ${V}`)],
  ['ChromeOS', new RegExp(`CrOS \\S+ ${V}`)],
  ['Linux', /Linux/],
]

function deviceType(ua: string): string {
  if (/SMART-TV|SmartTV|AppleTV|CrKey/i.test(ua)) return 'tv'
  if (/PlayStation|Xbox|Nintendo/i.test(ua)) return 'console'
  if (/iPad|Tablet/i.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'tablet'
  if (/Mobi|iPhone/.test(ua)) return 'mobile'
  return 'desktop'
}

export function parseUserAgent(ua: string): UaResult {
  const out: UaInfo = { deviceType: 'desktop', isBot: false }
  for (const [name, re] of BROWSERS) {
    const m = re.exec(ua)
    if (m) {
      out.browser = name
      const v = majorMinor(m[1])
      if (v !== undefined) out.browserVersion = v
      break
    }
  }
  for (const [name, re] of OSES) {
    const m = re.exec(ua)
    if (m) {
      out.os = name
      const v = majorMinor(m[1])
      if (v !== undefined) out.osVersion = v
      break
    }
  }
  if (BOT_RE.test(ua)) {
    out.deviceType = 'bot'
    out.isBot = true
    return { ua: out, botSuspected: true }
  }
  out.deviceType = deviceType(ua)
  return { ua: out, botSuspected: false }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `merged` is the batch+event context; `keyKind` the write key's kind. */
export function parseUa(merged: Record<string, unknown>, keyKind: 'write' | 'server'): UaResult {
  if (typeof merged.userAgent === 'string' && merged.userAgent.length > 0) {
    return parseUserAgent(merged.userAgent)
  }
  if (isObj(merged.os)) {
    const ua: UaInfo = { deviceType: 'mobile', isBot: false }
    if (typeof merged.os.name === 'string') ua.os = merged.os.name
    const v = typeof merged.os.version === 'string' ? majorMinor(merged.os.version) : undefined
    if (v !== undefined) ua.osVersion = v
    const dt =
      isObj(merged.device) && typeof merged.device.type === 'string'
        ? merged.device.type.toLowerCase()
        : ''
    if (dt === 'ipad' || dt === 'tablet') ua.deviceType = 'tablet'
    return { ua, botSuspected: false }
  }
  if (keyKind === 'server') {
    return { ua: { deviceType: 'server', isBot: false }, botSuspected: false }
  }
  return { ua: { deviceType: 'unknown', isBot: false }, botSuspected: false }
}
