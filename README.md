# Sigwell

Sigwell is a self-hosted product analytics platform that runs entirely on the Cloudflare free tier: a TypeScript collector, Workers Analytics Engine for trends, a Durable Object for the live view and daily Parquet archive on R2, and a React dashboard with DuckDB-WASM and a Rust-to-WASM chart renderer. The design lives in [docs/README.md](docs/README.md); the current build plan is [docs/00-build-plan-cloudflare.md](docs/00-build-plan-cloudflare.md).

## Prerequisites

- Node 26 (version in `.nvmrc`; `fnm use` or `nvm use`)
- pnpm 10: `npm i -g pnpm@10`

## Getting started

New to the team? Ask the owner to run `pnpm team:invite <your email>`, then:

```bash
pnpm onboard
pnpm dev:all
```

Open http://localhost:5173. Details and the one-time account setup: [docs/11-setup-guide.md](docs/11-setup-guide.md).

## Commands

```bash
pnpm install
pnpm build
pnpm test
pnpm lint
pnpm typecheck
pnpm format            # prettier --write
pnpm --filter <name> <script>
```

## Layout

```
apps/
  collector/      # Worker: /v1/batch, /v1/import
  query/          # Worker: query API, archive proxy, also hosts the LiveDO class
  dashboard/      # Pages: React + Vite + TanStack + React Aria + DuckDB-WASM
packages/
  spec/           # Segment-Spec JSON Schemas + TypeBox + build-time validators
  http/           # tiny router + middleware for plain fetch handlers
  charts/         # Rust crate -> WASM (WebGPU / WebGL2) + React wrapper
  sdk-web/        # TypeScript SDK (IndexedDB queue)
  query-spec/     # typed query spec -> AE SQL / DuckDB SQL compilers
  auth/           # Clerk JWT verification, role checks, API keys, webhooks
  db/             # Kysely layer over D1 (added by the ticket breakdown)
infra/            # wrangler config, D1 migrations, r2-lifecycle.json
scripts/          # setup/onboarding (scripts/setup), merge-check, load test, one-off scripts
app/              # throwaway dashboard prototype on mock data
docs/, tickets/, prototypes/
```

## The `app/` prototype

`app/` (`@analytics/prototype`) is in the pnpm workspace so it keeps typechecking against `@analytics/spec` the same way the real apps resolve it, with one package manager for everything. It is not deployed and is excluded from lint and format. It keeps its own TypeScript 7; everything else uses TypeScript 5.9 from the root.

## Rust

`packages/charts` will need `rustup` and `wasm-pack` once T23 lands. Not needed yet.

## License

Sigwell is licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later). See [LICENSE](LICENSE).
