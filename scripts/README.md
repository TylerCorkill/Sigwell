# scripts

One-off scripts (e.g. `delete-user.sql`, v1). See doc 00 §6.

## merge-check

`pnpm merge-check` runs after every merge in a multi-agent build (see `docs/12-multi-agent-builds.md`). It runs four checks; name some to run only those:

- `typecheck`: lint and typecheck every package with `--force` (no Turbo cache).
- `todos`: fails on a `TODO(Tnn)` whose ticket is already merged. Accepted ones go in `merge-check-allow.txt` with a reason.
- `deps`: fails on two majors of `@clerk/*`, `@sentry/*` or `wrangler` in the lockfile, and on a deprecated direct dependency (queries npm). Known deprecations go in `merge-check-allow.txt`.
- `clean-test`: runs the tests in a fresh worktree of `HEAD`, so commit first. Extra Turbo args go after `--`, for example `pnpm merge-check clean-test -- --filter=!@analytics/charts` when the local ChromeDriver doesn't match Chrome.

CI runs `typecheck todos deps` on every push.
