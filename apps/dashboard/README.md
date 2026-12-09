# @analytics/dashboard

The Pulse dashboard: Vite + React 19 + TypeScript, TanStack Router (code-based) + Query, Tailwind v4 + React Aria Components, Clerk for sign-in. Deployed to Cloudflare Pages project `pulse-dashboard`, on the same hostname as the Query Worker's `/api/*`.

## Run locally

```sh
cp apps/dashboard/.env.example apps/dashboard/.env.local   # then put a Clerk DEVELOPMENT publishable key (pk_test_...) in it
pnpm dev:workers                                           # query Worker on 8788 (collector on 8787); the dashboard only needs the query Worker
pnpm --filter @analytics/dashboard dev                     # http://localhost:5173
```

`vite dev` proxies `/api` (including WebSockets, for `/api/live`) to `VITE_API_PROXY_TARGET` (default `http://localhost:8788`) with `changeOrigin: false`, so the browser's `Origin: http://localhost:5173` header reaches the Query Worker. **T17's dev `authorizedParties` must include `http://localhost:5173`** (the local `APP_ORIGIN` in `apps/query/wrangler.toml` already is). Without `VITE_CLERK_PUBLISHABLE_KEY` the app shows "Missing VITE_CLERK_PUBLISHABLE_KEY".

**Build the SDK once before `pnpm dev`** (`pnpm --filter @analytics/sdk-web build`; Turbo does it before `build`/`test`/`typecheck`). The Members & keys page imports `@analytics/sdk-web/snippet` and serves `packages/sdk-web/dist/pulse.iife.js` itself (see below). Without the file, `vite dev` warns once and the script-tag URL answers 404; `vite build` fails.

Scripts: `dev`, `build` (typecheck + `vite build` into `dist/`, hidden sourcemaps for Sentry), `preview`, `typecheck`, `lint`, `test` (Vitest, no network, Clerk mocked), `e2e` (Playwright), `deploy` (`wrangler pages deploy dist --project-name pulse-dashboard`, needs `wrangler login`).

## Environment variables (`.env.example`)

| Var                          | Used for                                                             |
| ---------------------------- | -------------------------------------------------------------------- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk (`pk_test_...` dev / `pk_live_...` prod)                       |
| `VITE_INGEST_HOST`           | Shown in the SDK snippet (T31); empty = "Ingest host not configured" |
| `VITE_SENTRY_DSN`            | Sentry DSN of `pulse-dashboard` (T08). Empty = Sentry off            |
| `VITE_SENTRY_RELEASE`        | Commit SHA, set by CI                                                |
| `VITE_API_PROXY_TARGET`      | Dev only: where `vite dev` proxies `/api`                            |

## Routes (`src/router.tsx`)

| Path                     | Page                                                         | Auth               |
| ------------------------ | ------------------------------------------------------------ | ------------------ |
| `/sign-in/*`             | `SignInPage` (Clerk `<SignIn>`)                              | public             |
| `/`                      | `HomeRedirect` (last project or first)                       | signed in          |
| `/projects/new`          | `CreateProjectPage`                                          | signed in          |
| `/p/$projectId`          | `ProjectLayout` (sidebar + `<Outlet/>`)                      | signed in + member |
| `/p/$projectId/overview` | placeholder (T28)                                            |                    |
| `/p/$projectId/live`     | placeholder (T29); dev `?debugLive=1` prints `all:1s` frames |                    |
| `/p/$projectId/insights` | placeholder (T30)                                            |                    |
| `/p/$projectId/settings` | `SettingsPage`: Members & keys + SDK snippet (T31)           |                    |
| `*`                      | `NotFoundPage`                                               |                    |
| Path                     | Page                                                           | Auth               |
| ------------------------ | -------------------------------------------------------------- | ------------------ |
| `/sign-in/*`             | `SignInPage` (Clerk `<SignIn>`)                                | public             |
| `/`                      | `HomeRedirect` (last project or first)                         | signed in          |
| `/projects/new`          | `CreateProjectPage`                                            | signed in          |
| `/p/$projectId`          | `ProjectLayout` (sidebar + `<Outlet/>`)                        | signed in + member |
| `/p/$projectId/overview` | placeholder (T28)                                              |                    |
| `/p/$projectId/live`     | `LivePage` (T29), search `range` + `hide` (hidden event names) |                    |
| `/p/$projectId/insights` | placeholder (T30)                                              |                    |
| `/p/$projectId/settings` | placeholder "Members & keys" (T31)                             |                    |
| `*`                      | `NotFoundPage`                                                 |                    |

Shared search params live in `src/search.ts` (`range`: `today | 7d | 30d | 90d`, default `30d`; unknown values fall back, never throw). Sidebar links keep `range`.

## How to add a page

1. Add a page component in `src/pages/`.
2. Declare its route in `src/router.tsx` (child of `projectRoute`, add it to `addChildren`; add `validateSearch` only for page-specific keys, extending `validateGlobalSearch`).
3. Add (or flip `phase: 'v0'` on) its entry in `NAV` in `src/shell/nav.ts`.

## Layout

- `src/api/`: `endpoints.ts` (the only file that knows URLs), `http.ts` (`ApiError`, Bearer token, 401 handling), `client.ts` (`createApi`, `useApi`), `hooks.ts` (`useProjects`, `useProject`, `useInsights`, `useEventNames`), `types.ts` (`PulseApi`).
- `src/live/`: `LiveClient` (one reference-counted WebSocket per project, reconnect/backoff/rotation), `LiveProvider` + `useLiveStatus()` / `useLiveFrames(channels, onFrame)`, and `liveBuckets.ts` (server clock, `Buckets10s`, `PerSecond`, `useNow`; shared by Overview and Live).
- `src/pages/live/`: the Live events page parts; `useLiveStream.ts` holds all page state in a plain `LiveStreamModel` (unit-tested with a fake clock).
- `src/shell/`: sidebar, project switcher, `ProjectLayout`, `nav.ts`.
- `src/ui/`: `PageHeader`, `Card`, `SegmentedControl`, `Spinner`, `EmptyState`, `ErrorBox`, `Button`, `chartsObservability.ts` (`wireChartsPanics`, call from the chart wrapper's mount effect, T28).
- `src/theme.ts`: palette, `colorFor(projectId, key, scope)` (persisted in `localStorage`), `useColor()`.

## E2E tests

`pnpm --filter @analytics/dashboard e2e` builds and serves the production bundle on port 4173 and stubs `/api/**` with `page.route` (`e2e/fixtures.ts`), so no Query Worker is needed. It does need a Clerk **development** instance with the email-code strategy enabled and a user `e2e+clerk_test@example.com` (code `424242`). Put `CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PUBLISHABLE_KEY` (same `pk_test_...`) and `CLERK_SECRET_KEY` in `.env.e2e.local` (git-ignored) or CI secrets (T02). Browsers are installed with `pnpm exec playwright install chromium`.

## Deploy

Cloudflare Pages project `pulse-dashboard`, output `dist/`, custom domain `app.example.com` (replace with the real one; the Query Worker owns `app.example.com/api/*`). No `404.html`, so Pages serves `index.html` for deep links. `public/_headers` sets `nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY` and immutable caching for `/assets/*`. Checks after deploy: `curl -sI https://app.example.com/api/projects` is a `401` JSON from the Worker; `curl -sI https://app.example.com/p/x/overview` is `200 text/html`.

## Hosted SDK script (T31)

`vite.config.ts` copies `packages/sdk-web/dist/pulse.iife.js` to `dist/sdk/analytics-web-<version>-<sha256 first 8 hex>.iife.js` (any SDK change gets a new name), injects the name as the `SDK_SCRIPT_FILE` global, and serves the same path in `vite dev`. `public/_headers` gives `/sdk/*` an immutable cache and `Access-Control-Allow-Origin: *` (customer sites load it cross-origin). The page's script-tag snippet uses `location.origin + '/sdk/' + SDK_SCRIPT_FILE`. E2E builds need `VITE_INGEST_HOST` set (e.g. in `.env.local`).

## Observability (T08)

`src/observability.ts` exports `initSentry()`, `reportChartsPanics(setPanicReporter)` and `SentryErrorBoundary`. `src/bootstrap.tsx` (`renderApp`) calls `initSentry()` first and wraps everything in `SentryErrorBoundary` with `CrashPage` as the fallback. Charts panics are wired lazily by `wireChartsPanics()` after the WASM loads (never at startup). `vite.config.ts` sets `build.sourcemap: 'hidden'`: CI uploads the maps to Sentry and deletes `dist/**/*.map` before `wrangler pages deploy`.
