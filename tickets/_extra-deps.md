# Dependency changes found during review (applied with the breakdown's deps)
T03 blocked by T04   # T04 checks whether R2 / Zero Trust need a card (doc 00: no card on file)
T08 blocked by T02   # T08 adds steps to T02's ci.yml
T27 related to T08   # T27 calls initSentry/reportChartsPanics from T08
T48 blocked by T33, T34, T14, T13   # /v1/import changes the archive proxy, DuckDB planner, LiveDO rollups, rate limits
T20 blocked by T06, T07, T08   # router/jsonError, createDb, createLogger
T16 blocked by T03, T05        # EVENTS_BUCKET/env, generated validators
T15 blocked by T14             # already in breakdown; extends IngestDelta
T17 related to T15             # T17 webhook calls LiveDO revoke (T15)
T32 related to T14             # T32 measures DO rows-written budget logged by T14
T13 blocked by T04             # picks rate-limit binding vs DO path from T04 item A6
T12 related to T09             # T12 and T13 extend T09's cached key query
T13 related to T09
T13 related to T03             # replaces INGEST_RATE_LIMITER placeholder with 4 bindings
T19 related to T27, T28        # T19 owns GET /api/projects/:id/event-names used by T27/T28; response shape {ok,timestamps,series,meta}
T33 related to T03, T17        # adds ARCHIVE_RATE_LIMITER binding, skips API_RATE_LIMITER on /api/archive/*
T33 related to T16             # relies on T16 validating manifests; parts events-NNN.parquet
T48 blocked by T33             # (already listed) reuses serveR2Object
T37 blocked by T45             # saved funnels, presets, timeToConvertEdges (T45 must precede T37)
T39 blocked by T19
T45 blocked by T35, T40        # DuckQuery/validateDuck/useDuckSpec; event catalog
T42 related to T03, T14, T15, T16, T19   # new wrangler vars/token scope; LiveDO ops tables; AE client
T32 related to T22, T28, T16   # needs flush(), test ids, archive log metrics
T46 related to T27             # SQL nav entry
T34 related to T33             # manifests endpoint contract
T44 related to T48            # suppression applies to /v1/import too
T50 blocked by T16            # shares the DO alarm via alarm-scheduler (refactors T16's setAlarm calls)
T40 related to T11            # T11 calls DO even when all events rejected
T41 related to T07            # newId('pp')
T47 blocked by T30             # extends EventPicker (single prop)
T47 related to T26, T27, T34   # extends format.ts, nav.ts, DuckQuery
T36 related to T26             # extends layout/format types
T32 related to T08             # runs on preview env where Workers Logs are on
