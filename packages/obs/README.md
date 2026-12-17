# @analytics/obs

Structured logging and Sentry wiring for the collector Worker, the query Worker and LiveDO (doc 08 #20). The only runtime dependency is `@sentry/cloudflare`. Browsers import the separate `@analytics/obs/scrub` entry, which has no Sentry runtime import.

```ts
import { createLogger, sentryOptions, sentryDebugAllowed } from '@analytics/obs'
import * as Sentry from '@sentry/cloudflare'

const log = createLogger({ service: 'collector', env: env.ENVIRONMENT, requestId })
log.info('batch accepted', { projectId, batchKey, events: 12, accepted: 12, status: 202 })
log.child({ projectId }).warn('batch partially rejected', { rejected: 2 })
log.error('live do unreachable', { errorCode: 'do_unreachable' }, err) // also Sentry.captureException

export default Sentry.withSentry((env) => sentryOptions(env, 'collector'), handler)
// LiveDO: export const LiveDO = Sentry.instrumentDurableObjectWithSentry((env) => sentryOptions(env, 'live-do'), LiveDOBase)
```

## One line per call

`console.log(JSON.stringify({ level, msg, service, env, ts, ...fields }))` (`console.warn` / `console.error` for those levels). Workers Logs indexes the JSON keys, so you can filter by `requestId`, `projectId`, `batchKey`. `debug` lines are emitted only when `env === 'dev'`.

Rules the logger enforces:

- **Allowlist.** Only the keys of `LogFields` are logged: `requestId route method status durationMs projectId writeKeyId batchKey clerkUserId events accepted rejected bytes isNew errorCode engine op dbSizeBytes attempt outcome ms consentDropped rejectCodes r2Ms doMs gzBytes sink object error reason failed total day path encodeMs files field count archive_cpu_ms archive_rows archive_bytes archive_sql_rows_written` (`outcome ms` added by T20, `consentDropped` through `error` by T11, `reason failed total` by T12, `day` through `archive_sql_rows_written` by T16). Any other key is dropped, and one `"dropped log fields"` warn per call lists the dropped key _names_ (never values).
- Strings longer than 200 chars are cut to 200 plus `…`. Objects and arrays for an allowed key are `JSON.stringify`'d, then cut the same way. A non-string `msg` goes through `String(msg)`.
- Every line carries `service`, `env` and `requestId` (if set).
- **`msg` is a fixed string written by us** (`"batch accepted"`), never interpolated with request data. Put variable data in fields.
- `error()` also calls `Sentry.captureException(err ?? new Error(msg))`. Tags (stringified): `requestId`, `projectId`, `route`, `errorCode`, `status`, when present. All logged fields go to `contexts.log`. The `service` tag comes from `sentryOptions`. If a handler logs with `error()` do not also rethrow into `withSentry` (the event would be reported twice); the T08 stubs log a `warn` before rethrowing.
- `clerkUserId` is the dashboard user's opaque Clerk id (`user_...`). Tracked end-user ids (`userId`, `anonymousId`, `distinctId`) are never logged, which is why the field is not called `userId`.

## Never logged, never sent to Sentry

Write keys, server keys, PATs, `Authorization` and `Cookie` headers, Clerk JWTs, client IPs (`cf-connecting-ip`, `x-forwarded-for`, `request.cf`), emails, names, user-agent strings, event payloads (`properties`, `traits`, `context`), tracked-user ids. `ingest.ip` is always null (`_context.md` decision 4), and logs follow the same rule.

## Sentry

`sentryOptions(env, service)` returns `{ dsn, environment, release, sendDefaultPii: false, tracesSampleRate: 0, beforeSend: scrubEvent, beforeSendTransaction: () => null, initialScope: { tags: { service } } }`. `SENTRY_DSN` empty, `unset` or missing gives `dsn: undefined`, which makes Sentry a no-op. Callers never add `initialScope` themselves.

`scrubEvent` removes `user`, `request.cookies/data/query_string/env`, all request headers except `content-type content-length origin cf-ray` (case-insensitive), stack-frame `vars` and `console` breadcrumbs, and replaces `/(wk|sk|pat)_(live|test)_[A-Za-z0-9]+/g` with `[key]` in messages, exception values, URLs, breadcrumbs, `extra` and `contexts`. `scrubBrowserEvent` also strips the URL query string and drops `ui.input` breadcrumbs.

`sentryDebugAllowed(request, env)` guards `GET /__debug/sentry` (collector) and `GET /api/__debug/sentry` (query): true only when `ENVIRONMENT !== 'production'`, `SENTRY_DEBUG_TOKEN` is set and non-empty, and the `x-pulse-debug` header equals it. Otherwise answer `404`.

## Required fields per service

Later tickets emit these (T09 collector, T14/T11 LiveDO, T17 query).

| Service   | When                                      | Fields                                                                                                                                                                                                            |
| --------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| collector | once per request (end)                    | `requestId`, `route`, `method`, `status`, `durationMs`; on `/v1/batch` (its own line, `routes/batch.ts`) also `projectId`?, `writeKeyId`?, `events`, `bytes`, `batchKey`?, `accepted`?, `rejected`?, `errorCode`? |
| query     | once per request (end)                    | `requestId`, `route`, `method`, `status`, `durationMs`, `projectId`?, `clerkUserId`?, `engine`?, `errorCode`?                                                                                                     |
| live-do   | per `ingest()` / alarm run / socket error | `op` (`ingest` \| `alarm` \| `ws`), `projectId`, `batchKey`?, `isNew`?, `dbSizeBytes`?, `attempt`?, `errorCode`?                                                                                                  |

`requestId` is the id T06's router puts on `ctx.requestId` (the `cf-ray` value or a UUID).

## Contract: collector to LiveDO

The collector passes `requestId` and `batchKey` into `LiveDO.ingest()`. The DO logs them on its `op: 'ingest'` line, so one batch can be followed from the collector line to the DO line by filtering Workers Logs on `batchKey` (or `requestId`). T11 / T14 implement the call.
