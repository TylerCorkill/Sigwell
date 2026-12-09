// Source of schema/batch-response.schema.json.
import { Type } from '@sinclair/typebox'
import { Const } from './helpers'
import { ref } from './ref'

export const BatchAccepted = Type.Object(
  {
    ok: Const(true),
    batchKey: Type.String({
      description:
        'Content hash the batch was stored under. Same value on a retry of the same events.',
      pattern: '^sha256:[0-9a-f]{64}$',
    }),
    duplicate: Type.Optional(
      Type.Boolean({
        description:
          'True when this exact batch had already been stored (a retry after a lost ack).',
      }),
    ),
    accepted: Type.Integer({ minimum: 0 }),
    rejected: Type.Array(
      Type.Object({
        index: Type.Integer({ minimum: 0 }),
        messageId: Type.Optional(Type.String()),
        code: Type.String({
          description: 'Open set; SDKs log unknown codes and move on.',
          examples: [
            'invalid_event',
            'missing_identity',
            'event_too_large',
            'timestamp_out_of_range',
            'unsupported_type',
            'reserved_event_name',
            'consent_denied',
          ],
        }),
        message: Type.Optional(Type.String()),
        path: Type.Optional(Type.String({ description: 'JSON Pointer into the request body.' })),
      }),
    ),
    warnings: Type.Optional(
      Type.Array(
        Type.Object({
          index: Type.Integer(),
          code: Type.String(),
          message: Type.Optional(Type.String()),
        }),
        {
          description: 'Tracking-plan violations and naming issues. The events were stored anyway.',
        },
      ),
    ),
  },
  {
    description:
      'HTTP 200. Every event is either durably stored (R2 + Durable Object) or durably quarantined with a reason. Nothing in `rejected` should be retried.',
  },
)

export const BatchFailed = Type.Object(
  {
    ok: Const(false),
    error: Type.Object({
      code: Type.String({
        examples: [
          'malformed_body',
          'batch_too_large',
          'unauthorized',
          'origin_not_allowed',
          'rate_limited',
          'unavailable',
          'storage_full',
        ],
      }),
      message: Type.String(),
      retryable: Type.Boolean({
        description:
          'true: keep the batch and retry with backoff. false: drop it (or split it, for batch_too_large).',
      }),
      retryAfterSec: Type.Optional(Type.Integer({ minimum: 0 })),
      split: Type.Optional(
        Type.Boolean({ description: 'Retry as two halves. Set with batch_too_large.' }),
      ),
    }),
  },
  { description: 'Any non-200. Nothing from the batch was stored.' },
)

export const BatchResponse = Type.Union(
  [ref(BatchAccepted, '#/$defs/accepted'), ref(BatchFailed, '#/$defs/failed')],
  {
    title: 'BatchResponse',
    description:
      'What the collector returns. SDKs act on `retryable` (and `retryAfterSec`), never on a hard-coded status table, so we can add codes later without shipping new SDKs.',
  },
)
