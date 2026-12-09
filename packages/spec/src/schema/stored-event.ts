// Source of schema/stored-event.schema.json. `Ingest` and `Enriched` are
// emitted inline under properties.ingest / properties.enriched.
import { Type } from '@sinclair/typebox'
import type { JsonValue } from '../json-value'
import { commonRef } from './common-refs'
import { Const, Enum, Loose } from './helpers'

const str = Type.String
const nullable = <T extends ReturnType<typeof Type.String> | ReturnType<typeof Type.Integer>>(
  t: T,
) => Type.Union([t, Type.Null()])

export const Ingest = Type.Object(
  {
    endpoint: Enum(['batch', 'import']),
    batchKey: str({ pattern: '^sha256:[0-9a-f]{64}$' }),
    writeKeyId: str({
      description:
        "The key's id (not the secret), so a leaked/revoked key's events can be found and purged.",
      pattern: '^key_[0-9A-Za-z]{10,40}$',
    }),
    collectorVersion: str(),
    skewMs: Type.Integer({
      description: 'timestamp minus originalTimestamp. 0 if no correction.',
    }),
    ip: Type.Union([str(), Type.Null()], {
      description:
        'null by default. If the project opts in: truncated (/24 IPv4, /48 IPv6). Raw IPs are never stored.',
    }),
    geo: Type.Object(
      {
        country: str({ description: 'ISO 3166-1 alpha-2, or XX if unknown.' }),
        region: Type.Optional(str()),
        regionCode: Type.Optional(str()),
        city: Type.Optional(str()),
        continent: Type.Optional(str()),
        timezone: Type.Optional(str()),
        asn: Type.Optional(Type.Integer()),
        isEU: Type.Optional(Type.Boolean()),
      },
      {
        description:
          'From Cloudflare request.cf at receipt. Must be captured now because the IP is not kept.',
      },
    ),
    flags: Type.Array(commonRef.flag(), { uniqueItems: true }),
  },
  {
    description: 'Facts captured at receipt. Cannot be recomputed later; never edited after write.',
  },
)

export const Enriched = Type.Object(
  {
    version: Type.Integer({ minimum: 1 }),
    ua: Type.Optional(
      Type.Object({
        browser: Type.Optional(str()),
        browserVersion: Type.Optional(str()),
        os: Type.Optional(str()),
        osVersion: Type.Optional(str()),
        deviceType: Type.Optional(
          Enum(['desktop', 'mobile', 'tablet', 'tv', 'console', 'bot', 'server', 'unknown']),
        ),
        isBot: Type.Optional(Type.Boolean()),
      }),
    ),
    page: Type.Optional(
      Type.Object({
        host: Type.Optional(str()),
        path: Type.Optional(str()),
        referrerDomain: Type.Optional(str({ description: '(direct) when there is none.' })),
      }),
    ),
    campaign: Type.Optional(
      Type.Object({
        source: Type.Optional(str()),
        medium: Type.Optional(str()),
        name: Type.Optional(str()),
        term: Type.Optional(str()),
        content: Type.Optional(str()),
      }),
    ),
    sessionId: Type.Optional(
      Type.Union([str(), Type.Null()], {
        description: 'context.session.id, lifted for convenience.',
      }),
    ),
    groups: Type.Optional(
      Type.Unsafe<Record<string, string>>(
        Type.Object(
          {},
          {
            description:
              'context.groups merged with context.groupId (as company). Group calls include their own group.',
            additionalProperties: str(),
          },
        ),
      ),
    ),
    sampleRate: Type.Optional(
      Type.Number({ description: 'From context.sampling.rate, default 1.' }),
    ),
    plan: Type.Optional(
      Type.Object(
        {
          planVersion: Type.Optional(nullable(Type.Integer())),
          status: Enum(['valid', 'violations', 'unplanned', 'no_plan']),
          violations: Type.Optional(
            Type.Array(
              Type.Object({
                code: str(),
                path: Type.Optional(str()),
                message: Type.Optional(str()),
              }),
            ),
          ),
        },
        {
          description:
            'Tracking-plan check result. Violations are recorded, never a reason to drop.',
        },
      ),
    ),
  },
  {
    description:
      'Recomputable. A replay may regenerate this block with a newer `version` without touching the rest of the row.',
  },
)

export const StoredEventV1 = Type.Object(
  {
    schemaVersion: Const(1, {
      description:
        'Version of THIS row shape. Bump on any breaking change; readers upcast old versions on read. Never rewrite archived files to migrate.',
    }),
    projectId: str({
      description:
        'Opaque, prefixed string (never an integer), stamped from the write key. Also in the R2 path, but rows must be self-describing when files are merged or moved.',
      pattern: '^prj_[0-9A-Za-z]{10,40}$',
    }),
    environment: Enum(['production', 'staging', 'development'], {
      description:
        'Stamped from the write key (each environment has its own key), never trusted from the client.',
    }),

    messageId: commonRef.messageId(),
    type: str({
      description: "Open enum on read: readers must skip types they don't know rather than fail.",
      examples: ['track', 'page', 'screen', 'identify', 'group', 'alias'],
    }),
    event: commonRef.eventName({
      description:
        "Always set, so every query can GROUP BY event. track: the client's name. Other types: $page, $screen, $identify, $group, $alias.",
    }),
    name: Type.Optional(str({ description: 'page/screen name.' })),
    category: Type.Optional(str({ description: 'page/screen category.' })),
    anonymousId: Type.Union([str(), Type.Null()]),
    userId: Type.Union([str(), Type.Null()]),
    groupId: Type.Optional(str({ description: 'group calls only.' })),
    groupType: Type.Optional(str({ description: 'group calls only; defaulted to company.' })),
    previousId: Type.Optional(str({ description: 'alias calls only.' })),
    properties: Type.Optional(commonRef.properties()),
    traits: Type.Optional(commonRef.traits()),
    context: commonRef.context(),
    integrations: Type.Optional(Loose<Record<string, JsonValue>>()),

    timestamp: commonRef.isoTimestamp({
      description:
        'Best estimate of when it happened, UTC: originalTimestamp corrected for device clock skew (receivedAt - (sentAt - originalTimestamp)), then clamped. All event-time queries use this.',
    }),
    originalTimestamp: commonRef.isoTimestamp({
      description: "The client's timestamp exactly as sent, so the correction can be redone.",
    }),
    sentAt: commonRef.isoTimestamp(),
    receivedAt: commonRef.isoTimestamp({
      description:
        'Collector clock. Decides the archive partition (dt=), so late events never rewrite closed days.',
    }),

    ingest: Ingest,
    enriched: Enriched,
  },
  {
    title: 'StoredEvent',
    description:
      "One stored event: an NDJSON line in R2 incoming/ (gzip), a row in archive/…/events.parquet (zstd; properties, traits, context and integrations as JSON string columns, ingest and enriched as structs; see docs/07 §3). This is the source of truth every other store is derived from, so it is designed to be replayed. Three layers: (1) the client's event, verbatim except context.ip; (2) `ingest`: facts only knowable at receipt (receive time, geo from the connecting IP, which key) that can never be recomputed; (3) `enriched`: anything recomputable from (1)+(2), versioned so a replay can regenerate it with a newer parser.",
  },
)
