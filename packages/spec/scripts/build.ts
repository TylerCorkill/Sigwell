// Emits schema/*.json and generated/validators/*.ts from the TypeBox sources in
// src/schema/. Run: pnpm --filter @analytics/spec build
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TSchema } from '@sinclair/typebox'
import { TypeCompiler } from '@sinclair/typebox/compiler'
import * as S from '../src/schema/index'
import { emitInfo } from '../src/schema/ref'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ID_BASE = 'https://spec.analytics.local'

type Json = unknown

/** Schema (with TypeBox symbols) -> plain JSON. `ref()` nodes become `$ref`s, enums become `enum`. */
function emit(node: Json): Json {
  if (Array.isArray(node)) return node.map(emit)
  if (node === null || typeof node !== 'object') return node
  const info = emitInfo(node)
  if (info?.kind === 'ref') return { ...info.overrides, $ref: info.pointer }
  const out: Record<string, Json> = {}
  for (const [k, v] of Object.entries(node)) {
    if (k === '$id') continue // TypeBox may add $id to sub-schemas; ours are set at the top only
    if (info?.kind === 'enum' && k === 'anyOf') continue
    // Type.Object adds `properties: {}` to open objects; legacy JSON has none.
    if (
      k === 'properties' &&
      (node as { type?: unknown }).type === 'object' &&
      Object.keys(v as object).length === 0
    )
      continue
    out[k] = emit(v)
  }
  if (info?.kind === 'enum') out.enum = [...info.values]
  return out
}

type FileSpec = {
  name: string
  /** Top-level schema (title, description and body come from it), or null for $defs-only files. */
  top: TSchema | null
  title?: string
  description?: string
  /** `$defs` key -> TypeBox schema. Explicit, not derived from export names. */
  defs: Record<string, TSchema>
}

const files: FileSpec[] = [
  {
    name: 'common',
    top: null,
    title: 'Shared definitions',
    description:
      'Building blocks used by the wire, stored and live schemas. Wire field names follow the Segment Spec (camelCase envelope) so existing Segment-compatible SDKs can point at our collector unchanged.',
    defs: {
      messageId: S.MessageId,
      isoTimestamp: S.IsoTimestamp,
      eventName: S.EventName,
      userId: S.UserId,
      anonymousId: S.AnonymousId,
      properties: S.Properties,
      traits: S.Traits,
      context: S.Context,
      flag: S.Flag,
    },
  },
  {
    name: 'wire-event',
    top: S.WireEvent,
    defs: {
      track: S.WireTrack,
      page: S.WirePage,
      screen: S.WireScreen,
      identify: S.WireIdentify,
      group: S.WireGroup,
      alias: S.WireAlias,
    },
  },
  { name: 'batch-request', top: S.BatchRequest, defs: {} },
  {
    name: 'batch-response',
    top: S.BatchResponse,
    defs: { accepted: S.BatchAccepted, failed: S.BatchFailed },
  },
  { name: 'stored-event', top: S.StoredEventV1, defs: {} },
  {
    name: 'derived',
    top: null,
    title: 'Derived and side-channel records',
    description:
      'Shapes produced from stored events, or alongside them: quarantined events, archive manifests, Analytics Engine data points, Durable Object live messages, deletion requests.',
    defs: {
      quarantinedEvent: S.QuarantinedEvent,
      archiveManifest: S.ArchiveManifest,
      aeDataPoint: S.AeDataPoint,
      liveServerMessage: S.LiveServerMessage,
      liveClientMessage: S.LiveClientMessage,
      deletionRequest: S.DeletionRequest,
    },
  },
]

function buildSchemaFile(f: FileSpec): Json {
  const body = f.top ? (emit(f.top) as Record<string, Json>) : {}
  const { title, description, ...rest } = body
  const out: Record<string, Json> = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `${ID_BASE}/${f.name}.schema.json`,
    title: title ?? f.title,
    description: description ?? f.description,
    ...rest,
  }
  if (Object.keys(f.defs).length) {
    out.$defs = Object.fromEntries(Object.entries(f.defs).map(([k, v]) => [k, emit(v)]))
  }
  return out
}

// Other packages typecheck against these files while `test` re-runs this build (turbo runs
// tasks in parallel), so never leave a file missing or half-written: skip unchanged files and
// replace changed ones atomically with a rename.
const written = new Set<string>()
const write = (path: string, content: string) => {
  written.add(path)
  mkdirSync(dirname(path), { recursive: true })
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, content)
  renameSync(tmp, path)
}

for (const f of files) {
  write(
    join(root, 'schema', `${f.name}.schema.json`),
    JSON.stringify(buildSchemaFile(f), null, 2) + '\n',
  )
}

// ---------------------------------------------------------------------------
// Validators

const pascal = (s: string) =>
  s
    .split('-')
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join('')

const targets: { file: string; source: string; schema: TSchema }[] = [
  { file: 'wire-event', source: 'wire-event', schema: S.WireEvent },
  { file: 'batch-request', source: 'batch-request', schema: S.BatchRequest },
  { file: 'batch-response', source: 'batch-response', schema: S.BatchResponse },
  { file: 'stored-event', source: 'stored-event', schema: S.StoredEventV1 },
  { file: 'quarantined-event', source: 'derived', schema: S.QuarantinedEvent },
  { file: 'archive-manifest', source: 'derived', schema: S.ArchiveManifest },
  { file: 'ae-datapoint', source: 'derived', schema: S.AeDataPoint },
  { file: 'live-server-message', source: 'derived', schema: S.LiveServerMessage },
  { file: 'live-client-message', source: 'derived', schema: S.LiveClientMessage },
  { file: 'deletion-request', source: 'derived', schema: S.DeletionRequest },
]

// Free variables TypeCompiler.Code bodies may use, and what the module provides for them.
const PROVIDED: Record<string, string> = {
  format:
    "const format = (f: string, v: string): boolean => (f === 'date-time' ? isDateTime(v) : false)",
  kind: 'const kind = (_k: string, _id: string, _v: unknown): boolean => false // no custom kinds in our schemas',
  // uniqueItems (stored-event ingest.flags) hashes elements with TypeBox's pure Hash, no eval
  hash: "import { Hash as hash } from '@sinclair/typebox/value'",
}
// Identifiers a body may call without us providing them (globals / built-ins).
const BUILTINS = new Set([
  'Array',
  'Object',
  'Number',
  'Math',
  'Date',
  'String',
  'Boolean',
  'Map',
  'Set',
  'BigInt',
  'RegExp',
  'Uint8Array',
  'Symbol',
  'Reflect',
  'JSON',
  'Error',
  'isNaN',
  'Number',
  'check',
  'function',
  'return',
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'typeof',
  'new',
])

/** Names called as free functions in `body` (`foo(`, not `.foo(`). */
function freeCalls(body: string): Set<string> {
  const stripped = body
    .replace(/= \/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+\/[a-z]*;/g, '= null;') // regex literals
    .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''")
  const names = new Set<string>()
  for (const m of stripped.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) names.add(m[1]!)
  return names
}

/**
 * TypeBox 0.34's TypeScript output is not valid under `strict`: it writes
 * `for (const value: any of array)` and `[].includes(key)` (typed never[]).
 * Patch exactly those, deterministically; `pnpm typecheck` covers generated/.
 */
function fixTypeScript(body: string): string {
  return body
    .replaceAll('((array) =>', '((array: any[]) =>')
    .replace(/for\s*\(const (\w+): any of /g, 'for (const $1 of ')
    .replaceAll('[].includes(', '([] as string[]).includes(')
}

function validatorModule(file: string, source: string, schema: TSchema): string {
  const exportName = `check${pascal(file)}`
  const body = fixTypeScript(TypeCompiler.Code(schema, [], { language: 'typescript' }))
  const calls = freeCalls(body)
  const used = Object.keys(PROVIDED).filter((n) => calls.has(n))
  for (const c of calls) {
    if (!(c in PROVIDED) && !BUILTINS.has(c)) {
      throw new Error(`generated validator for ${file} references unknown identifier "${c}"`)
    }
  }
  const lines = [`// GENERATED by scripts/build.ts - do not edit. Source: src/schema/${source}.ts`]
  if (used.includes('format')) lines.push("import { isDateTime } from '../../src/formats'")
  const provided = used.map((n) => PROVIDED[n]!)
  lines.push(...provided.filter((l) => l.startsWith('import ')))
  lines.push(...provided.filter((l) => !l.startsWith('import ')))
  lines.push(
    `export const ${exportName}: (value: unknown) => boolean = (() => {`,
    ...body.split('\n').map((l) => (l ? `  ${l}` : l)),
    '})()',
    '',
  )
  return lines.join('\n')
}

const outDir = join(root, 'generated', 'validators')
mkdirSync(outDir, { recursive: true })

for (const t of targets)
  write(join(outDir, `${t.file}.ts`), validatorModule(t.file, t.source, t.schema))
write(
  join(outDir, 'index.ts'),
  targets.map((t) => `export { check${pascal(t.file)} } from './${t.file}'`).join('\n') +
    "\nexport { checkStoredEvent as checkStoredEventV1 } from './stored-event'\n", // alias named in the T05 text
)

// drop stale files (after writing the new ones) so renames don't linger
for (const f of readdirSync(outDir)) if (!written.has(join(outDir, f))) rmSync(join(outDir, f))

console.log(`wrote ${files.length} schemas and ${targets.length} validators`)
