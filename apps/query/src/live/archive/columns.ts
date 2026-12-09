// Parquet column mapping (doc 07 §3) as data. encode.ts builds the Parquet schema AND converts rows
// from this tree, and a unit test checks it covers every StoredEvent schema property.

export type LeafType = 'string' | 'int32' | 'int64' | 'double' | 'boolean' | 'timestamp' | 'json'

export interface LeafColumn {
  name: string
  type: LeafType
  nullable: boolean
}
export interface StructColumn {
  name: string
  type: 'struct'
  nullable: boolean
  fields: Column[]
}
export interface ListColumn {
  name: string
  type: 'list'
  nullable: boolean
  /** Elements are never null. */
  element: 'string'
}
export type Column = LeafColumn | StructColumn | ListColumn

const s = (name: string, nullable = true): LeafColumn => ({ name, type: 'string', nullable })
const ts = (name: string, nullable = true): LeafColumn => ({ name, type: 'timestamp', nullable })
const json = (name: string): LeafColumn => ({ name, type: 'json', nullable: true })
const struct = (name: string, nullable: boolean, fields: Column[]): StructColumn => ({
  name,
  type: 'struct',
  nullable,
  fields,
})

export const COLUMNS: Column[] = [
  { name: 'schemaVersion', type: 'int32', nullable: false },
  s('projectId', false),
  s('environment', false),
  s('messageId', false),
  s('type', false),
  s('event', false),
  s('name'),
  s('category'),
  s('anonymousId'),
  s('userId'),
  s('groupId'),
  s('groupType'),
  s('previousId'),
  json('properties'),
  json('traits'),
  json('context'),
  json('integrations'),
  ts('timestamp', false),
  ts('originalTimestamp'),
  ts('sentAt'),
  ts('receivedAt', false),
  struct('ingest', false, [
    s('endpoint', false),
    s('batchKey', false),
    s('writeKeyId', false),
    s('collectorVersion', false),
    { name: 'skewMs', type: 'int64', nullable: false },
    s('ip'),
    struct('geo', false, [
      s('country', false),
      s('region'),
      s('regionCode'),
      s('city'),
      s('continent'),
      s('timezone'),
      { name: 'asn', type: 'int64', nullable: true },
      { name: 'isEU', type: 'boolean', nullable: true },
    ]),
    { name: 'flags', type: 'list', nullable: false, element: 'string' },
  ]),
  struct('enriched', false, [
    { name: 'version', type: 'int32', nullable: true },
    struct('ua', true, [
      s('browser'),
      s('browserVersion'),
      s('os'),
      s('osVersion'),
      s('deviceType'),
      { name: 'isBot', type: 'boolean', nullable: true },
    ]),
    struct('page', true, [s('host'), s('path'), s('referrerDomain')]),
    struct('campaign', true, [s('source'), s('medium'), s('name'), s('term'), s('content')]),
    s('sessionId'),
    // JSON.stringify(enriched.groups): keys are customer-chosen group types.
    json('groups'),
    { name: 'sampleRate', type: 'double', nullable: true },
    struct('plan', true, [
      { name: 'planVersion', type: 'int32', nullable: true },
      s('status'),
      json('violations'),
    ]),
  ]),
]
