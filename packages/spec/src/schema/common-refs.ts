// `$ref`s into common.schema.json#/$defs/<key>. Each helper returns a fresh
// inline copy (for the compiler) that the JSON emitter writes as a `$ref`.
import type { TSchema } from '@sinclair/typebox'
import {
  AnonymousId,
  Context,
  EventName,
  Flag,
  IsoTimestamp,
  MessageId,
  Properties,
  Traits,
  UserId,
} from './common'
import { ref } from './ref'

type Overrides = { description?: string }
const c =
  <T extends TSchema>(target: T, key: string) =>
  (overrides?: Overrides): T =>
    ref(target, `common.schema.json#/$defs/${key}`, overrides)

export const commonRef = {
  messageId: c(MessageId, 'messageId'),
  isoTimestamp: c(IsoTimestamp, 'isoTimestamp'),
  eventName: c(EventName, 'eventName'),
  userId: c(UserId, 'userId'),
  anonymousId: c(AnonymousId, 'anonymousId'),
  properties: c(Properties, 'properties'),
  traits: c(Traits, 'traits'),
  context: c(Context, 'context'),
  flag: c(Flag, 'flag'),
}
