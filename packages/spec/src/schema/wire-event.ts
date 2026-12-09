// Source of schema/wire-event.schema.json.
//
// Each branch is a complete Type.Object (base fields + its own) so that
// Static<typeof WireEvent> is a proper discriminated union. The "at least one
// of anonymousId / userId" rule is emitted as `allOf: [{ anyOf: [...] }]` and
// enforced by hasIdentity() in src/checks.ts (the 0.34 compiler ignores it).
import { Type } from '@sinclair/typebox'
import type { JsonValue } from '../json-value'
import { commonRef } from './common-refs'
import { Const, Loose } from './helpers'
import { ref } from './ref'

const base = () => ({
  messageId: commonRef.messageId(),
  timestamp: commonRef.isoTimestamp({
    description: 'When it happened, on the device clock. The collector corrects skew using sentAt.',
  }),
  sentAt: Type.Optional(
    commonRef.isoTimestamp({ description: "Optional per-event override of the batch's sentAt." }),
  ),
  anonymousId: Type.Optional(commonRef.anonymousId()),
  userId: Type.Optional(commonRef.userId()),
  context: Type.Optional(commonRef.context()),
  integrations: Type.Optional(
    Loose<Record<string, JsonValue>>({
      description: 'Segment field, accepted and stored, ignored by us.',
    }),
  ),
})

export const WireTrack = Type.Object({
  type: Const('track'),
  ...base(),
  event: commonRef.eventName(),
  properties: Type.Optional(commonRef.properties()),
})

export const WirePage = Type.Object(
  {
    type: Const('page'),
    ...base(),
    name: Type.Optional(Type.String({ maxLength: 255 })),
    category: Type.Optional(Type.String({ maxLength: 255 })),
    properties: Type.Optional(commonRef.properties()),
  },
  { description: 'Web page view. Stored with event = "$page".' },
)

export const WireScreen = Type.Object(
  {
    type: Const('screen'),
    ...base(),
    name: Type.Optional(Type.String({ maxLength: 255 })),
    category: Type.Optional(Type.String({ maxLength: 255 })),
    properties: Type.Optional(commonRef.properties()),
  },
  { description: 'Mobile screen view. Stored with event = "$screen".' },
)

export const WireIdentify = Type.Object(
  {
    type: Const('identify'),
    ...base(),
    traits: Type.Optional(commonRef.traits()),
  },
  {
    description:
      'Ties anonymousId to userId and/or sets user traits. Stored with event = "$identify". Identity is resolved at query time from these rows, never rewritten into past events.',
  },
)

export const WireGroup = Type.Object(
  {
    type: Const('group'),
    ...base(),
    groupId: Type.String({ minLength: 1, maxLength: 255 }),
    groupType: Type.Optional(
      Type.String({
        description: 'Our extension; Segment has only one implicit type. Defaults to "company".',
        pattern: '^[a-z][a-z0-9_]{0,31}$',
        default: 'company',
      }),
    ),
    traits: Type.Optional(commonRef.traits()),
  },
  {
    description:
      'Associates the user with an account/workspace and sets its traits. Stored with event = "$group".',
  },
)

export const WireAlias = Type.Object(
  {
    type: Const('alias'),
    ...base(),
    // alias requires userId; override the optional base field
    userId: commonRef.userId(),
    previousId: Type.String({ minLength: 1, maxLength: 255 }),
  },
  { description: 'Merges two user ids (previousId -> userId). Stored with event = "$alias".' },
)

export const WireEvent = Type.Union(
  [
    ref(WireTrack, '#/$defs/track'),
    ref(WirePage, '#/$defs/page'),
    ref(WireScreen, '#/$defs/screen'),
    ref(WireIdentify, '#/$defs/identify'),
    ref(WireGroup, '#/$defs/group'),
    ref(WireAlias, '#/$defs/alias'),
  ],
  {
    title: 'WireEvent',
    description:
      'One event as an SDK sends it inside POST /v1/batch or /v1/import. Segment Spec, six call types. The collector validates each event on its own: one bad event never fails the batch.',
    // Not enforced by the compiler; hasIdentity() in src/checks.ts does it.
    allOf: [{ anyOf: [{ required: ['anonymousId'] }, { required: ['userId'] }] }],
  },
)
