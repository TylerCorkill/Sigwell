// tsup cannot inline the types-only `@analytics/spec` import into dist/index.d.ts, and the
// published package must not reference a private workspace package. Replace the import with
// the two (stable, trivial) type aliases it provided. Fails loudly if the import changes shape.
import { readFileSync, writeFileSync } from 'node:fs'

const file = new URL('../dist/index.d.ts', import.meta.url)
let src = readFileSync(file, 'utf8')
const re = /^(import|export) \{ Properties \} from '@analytics\/spec';\n/gm
if (!re.test(src))
  throw new Error("dist/index.d.ts: expected `{ Properties }` from '@analytics/spec'")
src = src.replace(re, '')
src +=
  '\n/** JSON value allowed in properties and traits. */\n' +
  'type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };\n' +
  'type Properties = Record<string, JsonValue>;\n' +
  'export type { JsonValue, Properties };\n'
if (src.includes('@analytics/spec'))
  throw new Error('dist/index.d.ts still references @analytics/spec')
writeFileSync(file, src)
