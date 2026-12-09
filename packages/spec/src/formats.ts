// Dependency-free RFC 3339 `date-time` checker. Shared by the TypeBox
// FormatRegistry (interpretive Value.Check / Value.Errors) and by the generated
// validators in generated/validators (which cannot use eval, so they get this
// function injected as `format`).
import { FormatRegistry } from '@sinclair/typebox'

const RE = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/

export function isDateTime(s: string): boolean {
  const m = RE.exec(s)
  if (!m) return false
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 60
  )
}

FormatRegistry.Set('date-time', isDateTime)
