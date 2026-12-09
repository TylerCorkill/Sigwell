export interface GeoResult {
  geo: Record<string, string | number | boolean>
  geoUnavailable: boolean
  /** the connecting IP was used for lookup, or a relayed context.ip was removed */
  ipDropped: boolean
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0

export function resolveGeo(
  cf: IncomingRequestCfProperties | undefined,
  keyKind: 'write' | 'server',
  hasContextIp: boolean,
): GeoResult {
  if (keyKind === 'server' || hasContextIp || cf === undefined) {
    return { geo: { country: 'XX' }, geoUnavailable: true, ipDropped: hasContextIp }
  }
  const c = cf as unknown as Record<string, unknown>
  const geo: GeoResult['geo'] = {
    country:
      typeof c.country === 'string' && /^[A-Za-z]{2}$/.test(c.country) && c.country !== 'T1'
        ? c.country
        : 'XX',
  }
  for (const k of ['region', 'regionCode', 'city', 'continent', 'timezone'] as const) {
    const v = c[k]
    if (nonEmpty(v)) geo[k] = v
  }
  if (typeof c.asn === 'number') geo.asn = c.asn
  geo.isEU = c.isEUCountry === '1'
  return { geo, geoUnavailable: false, ipDropped: true }
}
