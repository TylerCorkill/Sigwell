// eslint-disable-next-line no-control-regex
export const CONTROL_CHARS = /[\u0000-\u001f]/

/** Single-quoted ClickHouse-style string literal. Backslash -> `\\`, quote -> `\'`. */
export function sqlString(s: string): string {
  if (CONTROL_CHARS.test(s)) throw new Error('control characters are not allowed in SQL literals')
  return `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}

/** Integers only, so a number can never carry SQL. */
export function sqlInt(n: number): string {
  if (!Number.isSafeInteger(n)) throw new Error(`not a safe integer: ${n}`)
  return String(n)
}
