// TypeBox source for the request body. scripts/build.ts compiles it into generated/validators/.
import { Type } from '@sinclair/typebox'

const AE_DIMENSIONS = [
  'path',
  'referrer_domain',
  'country',
  'region',
  'os',
  'browser',
  'device_type',
  'utm_source',
  'utm_campaign',
] as const

const lit = <T extends string>(v: T) => Type.Literal(v)

export const InsightsQuerySchema = Type.Object(
  {
    kind: Type.Literal('insights'),
    // Count (1..10) and per-name rules are checked in validateInsights, after this schema.
    events: Type.Array(Type.String()),
    aggregation: Type.Union([lit('total'), lit('unique_users')]),
    breakdown: Type.Union([
      lit('none'),
      ...AE_DIMENSIONS.map(lit),
      Type.String({ pattern: '^property:[a-z][a-z0-9_]{0,63}$' }),
    ]),
    interval: Type.Union([lit('minute'), lit('hour'), lit('day'), lit('week')]),
    range: Type.Object(
      { lastDays: Type.Integer({ minimum: 0, maximum: 3650 }) },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
)
