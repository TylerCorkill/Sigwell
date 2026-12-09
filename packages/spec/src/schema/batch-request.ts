// Source of schema/batch-request.schema.json.
import { Type } from '@sinclair/typebox'
import { commonRef } from './common-refs'
import { Loose } from './helpers'

export const BatchRequest = Type.Object(
  {
    batch: Type.Array(Loose<Record<string, unknown>>(), {
      minItems: 1,
      maxItems: 10000,
      description:
        'Each item is validated against wire-event.schema.json individually by the collector, so it is typed loosely here.',
    }),
    sentAt: commonRef.isoTimestamp({
      description:
        'Device clock at flush time. Used with receivedAt to correct per-event timestamps.',
    }),
    writeKey: Type.Optional(
      Type.String({
        description:
          "Only for clients that can't set an Authorization header. Ignored if the header is present.",
        pattern: '^wk_(live|test)_[A-Za-z0-9]{16,64}$',
      }),
    ),
    context: Type.Optional(
      commonRef.context({
        description:
          "Batch-level defaults shallow-merged under each event's own context (event wins). Saves bytes for library/app/device. Stored rows always carry the merged result.",
      }),
    ),
    attempt: Type.Optional(
      Type.Integer({
        description:
          '1 on first send, incremented per retry. Diagnostic only; not part of the batch key.',
        minimum: 1,
      }),
    ),
  },
  {
    title: 'BatchRequest',
    description:
      "Body of POST https://ingest.example.com/v1/batch (and /v1/import). Auth is the write key in `Authorization: Basic base64(writeKey:)`, or in the body's writeKey field when the client cannot set headers (navigator.sendBeacon on page hide). Content-Type may be application/json or text/plain (beacons avoid a CORS preflight that way); Content-Encoding: gzip is accepted. Limits: 1 MB decoded, 100 events, 32 KB per event (import: 20 MB, 10,000 events, server key only).",
  },
)
