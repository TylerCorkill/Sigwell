// Source of schema/derived.schema.json ($defs only).
import { Type } from '@sinclair/typebox'
import { commonRef } from './common-refs'
import { Const, Enum } from './helpers'

const str = Type.String

export const QuarantinedEvent = Type.Object(
  {
    schemaVersion: Const(1),
    projectId: str(),
    receivedAt: commonRef.isoTimestamp(),
    batchKey: str(),
    index: Type.Integer(),
    code: str(),
    message: Type.Optional(str()),
    path: Type.Optional(str()),
    // Legacy: "type": [object, array, string, number, boolean, null] = any JSON value.
    raw: Type.Unknown({
      description: 'The event exactly as received (any JSON).',
      type: ['object', 'array', 'string', 'number', 'boolean', 'null'],
    }),
  },
  {
    description:
      'One NDJSON line in rejected/project_id=…/dt=…/<batchKey>.ndjson.gz. Anything the collector refuses per-event lands here so it can be fixed and replayed instead of lost, except consent_denied events, which are counted and dropped. Kept 90 days.',
  },
)

export const ArchiveManifest = Type.Object(
  {
    schemaVersion: Const(1),
    projectId: str(),
    dt: str({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
    files: Type.Array(
      Type.Object({
        path: str(),
        bytes: Type.Integer(),
        events: Type.Integer(),
        sha256: Type.Optional(str()),
      }),
    ),
    minTimestamp: commonRef.isoTimestamp(),
    maxTimestamp: commonRef.isoTimestamp(),
    eventTimeDays: Type.Unsafe<Record<string, number>>(
      Type.Object(
        {},
        {
          description: 'Event count per event-time day contained in this receive-day file.',
          additionalProperties: Type.Integer(),
        },
      ),
    ),
    rowSchemaVersions: Type.Array(Type.Integer()),
    enrichmentVersions: Type.Optional(Type.Array(Type.Integer())),
    writtenAt: Type.Optional(commonRef.isoTimestamp()),
  },
  {
    description:
      'archive/project_id=…/dt=…/_manifest.json, written by the Durable Object alarm next to events.parquet. Lets DuckDB pick files by EVENT time even though files are partitioned by RECEIVE time.',
  },
)

export const AeDataPoint = Type.Object(
  {
    indexes: Type.Array(str(), { minItems: 1, maxItems: 1 }),
    blobs: Type.Array(Type.Union([str(), Type.Null()]), { maxItems: 20 }),
    doubles: Type.Array(Type.Number(), { maxItems: 20 }),
  },
  {
    description:
      "What the collector passes to writeDataPoint, written here as JSON for review. Slot positions are a published layout: layout N's slots never change meaning. double5 carries the layout version so queries can tell layouts apart during the 90-day overlap.",
  },
)

export const LiveServerMessage = Type.Object(
  {
    v: Const(1),
    type: str({ examples: ['hello', 'tick', 'events', 'rollup_delta', 'error', 'pong'] }),
  },
  {
    description:
      "Durable Object -> dashboard over WebSocket (/api/live). `v` is the protocol version; clients ignore message types they don't know.",
  },
)

export const LiveClientMessage = Type.Object(
  {
    v: Const(1),
    type: Enum(['subscribe', 'unsubscribe', 'ping']),
    channels: Type.Optional(Type.Array(str({ pattern: '^(event:[^:]+|all):(1s|10s)$|^stream$' }))),
  },
  { description: 'Dashboard -> Durable Object.' },
)

export const DeletionRequest = Type.Object(
  {
    id: str({ pattern: '^del_' }),
    projectId: str(),
    subject: Type.Object({
      userIds: Type.Optional(Type.Array(str())),
      anonymousIds: Type.Optional(Type.Array(str())),
    }),
    suppressNewEvents: Type.Boolean(),
    requestedBy: Type.Optional(str()),
    requestedAt: commonRef.isoTimestamp(),
    status: Enum(['pending', 'archive_rewritten', 'incoming_purged', 'done', 'failed']),
    completedAt: Type.Optional(Type.Union([str(), Type.Null()])),
    filesRewritten: Type.Optional(Type.Array(str())),
  },
  {
    description:
      'Row in D1 deletion_requests. Drives the DuckDB rewrite of archive files and adds a suppression entry so the collector drops new events for the same ids.',
  },
)

/**
 * Trimmed event for the live stream. No traits, no properties, no raw ids.
 * Typing only: not emitted into derived.schema.json (the wire protocol schema
 * for server frames is deliberately loose, see LiveServerMessage).
 */
export const LiveEvent = Type.Object({
  messageId: str(),
  event: str(),
  timestamp: commonRef.isoTimestamp(),
  receivedAt: commonRef.isoTimestamp(),
  /** "user:<id>" or "anon:<first 8 chars>". */
  who: str(),
  country: str(),
  os: Type.Optional(str()),
  path: Type.Optional(str()),
})
