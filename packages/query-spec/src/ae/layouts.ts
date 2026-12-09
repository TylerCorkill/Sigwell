import { AE_LAYOUT_V1 } from '@analytics/spec'

/** A layout: array position `i` is slot `blob<i+1>` / `double<i+1>`. */
export interface AeLayout {
  version: number
  blobs: readonly string[]
  doubles: readonly string[]
}

/** Derived from @analytics/spec; add layout 2 here when it ships. */
export const AE_LAYOUTS: Record<number, AeLayout> = {
  1: AE_LAYOUT_V1,
}

/** Layouts that may still have data in AE (90 days); the compiler emits one SELECT per entry. */
export const ACTIVE_LAYOUTS: readonly number[] = [1]

/** `slotOf(layout, 'country')` -> `'blob6'`; `slotOf(layout, 'countWeight')` -> `'double4'`. */
export function slotOf(layout: AeLayout, field: string): string {
  const b = layout.blobs.indexOf(field)
  if (b >= 0) return `blob${b + 1}`
  const d = layout.doubles.indexOf(field)
  if (d >= 0) return `double${d + 1}`
  throw new Error(`layout v${layout.version} has no field "${field}"`)
}

/** Breakdown dimension -> layout field. */
export const DIMENSION_FIELD = {
  path: 'path',
  referrer_domain: 'referrerDomain',
  country: 'country',
  region: 'regionCode',
  os: 'os',
  browser: 'browser',
  device_type: 'deviceType',
  utm_source: 'utmSource',
  utm_campaign: 'utmCampaign',
} as const
