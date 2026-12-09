# @analytics/sdk-web

Pulse web SDK: a small TypeScript client that speaks the Segment-compatible wire format
(`docs/07-event-schema.md` §2) to the collector's `POST /v1/batch`. It batches, keeps events in
an IndexedDB queue, retries from the response's `retryable` / `split` fields, and flushes on page
hide. Zero runtime dependencies; `dist/pulse.iife.js` is under 8 KB gzip (enforced by `pnpm test`).

Not published to npm yet. The package is `private`; `pnpm --filter @analytics/sdk-web pack`
produces an installable tarball.

## Install

```ts
import { Analytics } from '@analytics/sdk-web'

export const analytics = Analytics.load({
  writeKey: 'wk_live_…',
  host: 'https://ingest.example.com',
})

analytics.page()
analytics.identify('user_1234', { plan: 'pro' })
analytics.track('project_created', { template: 'web' })
```

Script tag: `<script src=".../pulse.iife.js">` exposes `window.PulseAnalytics.Analytics.load(...)`.
The dashboard's install snippets come from `@analytics/sdk-web/snippet` (`npmSnippet`,
`scriptTagSnippet`), which has no DOM access.

## API

| Call                                   | Wire type  | Notes                                                                                                |
| -------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------- |
| `track(event, props?, options?)`       | `track`    | `event` non-empty, <= 255 chars, must not start with `$`                                             |
| `page(name?, props?, options?)`        | `page`     | `properties` = `{ path, url, title, referrer }` then your props; stored as `$page`                   |
| `identify(userId?, traits?, options?)` | `identify` | needs `userId` or `traits`; `userId` is remembered                                                   |
| `group(groupId, traits?, options?)`    | `group`    | `options.groupType` (default `company`); max 5 types remembered; later events carry `context.groups` |
| `alias(userId, previousId?, options?)` | `alias`    | `previousId` defaults to the remembered `userId`, else `anonymousId`                                 |
| `reset()`                              | -          | new `anonymousId`, clears `userId` + groups, `seq` to 0, new session. Queued events keep old ids     |
| `flush()`                              | -          | batch everything queued and send now; resolves when the outbox is empty or waiting on backoff        |
| `getAnonymousId()`                     | -          |                                                                                                      |
| `destroy()`                            | -          | stop timers/listeners and forget the instance (queued events stay on the device)                     |

`options` = `{ timestamp?: Date | string, context?: object }`; `options.context` is shallow-merged
over the per-event context (caller wins), e.g. `{ consent: { categories: { analytics: true } } }`.
The SDK never throws into the host page: bad input is a no-op plus `console.error('[pulse] ...')`.
`Analytics.load` with the same write key returns the same instance. Without a browser (SSR) or with
an invalid write key it returns a no-op instance.

## Config

| Option          | Default                      | Rule                                                             |
| --------------- | ---------------------------- | ---------------------------------------------------------------- |
| `writeKey`      | required                     | `^wk_(live\|test)_[A-Za-z0-9]{16,64}$`                           |
| `host`          | `https://ingest.example.com` | `http(s)://`, trailing `/` stripped; posts to `${host}/v1/batch` |
| `flushAt`       | `20`                         | integer 1..100                                                   |
| `flushInterval` | `10000` ms                   | finite number >= 1000                                            |
| `maxQueueSize`  | `1000`                       | integer >= `flushAt`; oldest events are dropped beyond it        |
| `sampling`      | none                         | `{ [storedEventName]: rate }`, rate in (0, 1]                    |
| `debug`         | `false`                      | `console.debug` every send/response                              |

A bad value logs `[pulse] invalid <option>, using default` and the default is used.

## Response handling

Decided from the response, in this order; never from `error.code`:

| Response                             | Action                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------ |
| 200                                  | batch removed; one `console.warn` per `rejected` entry (never retried)                     |
| `error.split === true` (413)         | batch halved into two new batches; a single event is dropped                               |
| 401 / 403                            | batch dropped, `console.error`, SDK halts for the rest of the page (next load tries again) |
| `error.retryable === false`          | batch dropped, `console.error`                                                             |
| `error.retryable === true`           | keep, back off (`retryAfterSec` honoured, capped at 1 h)                                   |
| `fetch` rejects                      | keep, back off                                                                             |
| no JSON error: >= 500 or 429 / other | keep and back off (`Retry-After` header honoured) / drop                                   |

Backoff: `min(30 s, 1 s * 2^(attempt-1)) * (0.5 .. 1.5)`, no attempt limit. A batch is frozen when
formed and resent unchanged, so a lost ack becomes `duplicate: true` at the collector. One request
is in flight per instance; `navigator.locks` keeps other tabs from sending at the same time.
On `pagehide` / hidden the SDK `sendBeacon`s every waiting batch (with `writeKey` in the body).

## Sampling

`sampling: { scroll_depth_reached: 0.1 }` keeps 10% of that stored event name (`'$page'` for
`page()`). Kept events carry `context.sampling.rate`; dropped events consume no `seq`. `identify`,
`group` and `alias` are never sampled.

## What is stored on the device

- `localStorage` (no cookies): `pulse:anonymousId`, `pulse:userId`, `pulse:groups`, `pulse:seq`,
  `pulse:session`. If `localStorage` throws, the same values live in memory for the page.
- IndexedDB database `pulse-sdk-<writeKey>`: `events` (waiting to be batched) and `outbox`
  (frozen batches). If IndexedDB is missing or does not open within 1 s, an in-memory queue is used.
  Writes are write-behind, so an event is only durable once its IndexedDB write has landed.
- Multi-tab: each tab loads the queue at page load; duplicates are absorbed by the collector's batch
  key and `messageId` dedupe.

## Tests

```bash
pnpm --filter @analytics/sdk-web test   # vitest (happy-dom, fake-indexeddb), then build, then size check
pnpm --filter @analytics/sdk-web build  # dist/index.js, dist/snippet.js, dist/pulse.iife.js, .d.ts
```

Manual smoke test: `test/manual.html` (instructions inside). End-to-end against the real collector
is T32.
