-- T32: e2e + load projects. Idempotent (INSERT OR IGNORE). Applied to the local D1 by
-- tests/e2e/setup/start-workers.sh on every start, and by hand to `preview` for the load runs:
--   sed "s/__E2E_CLERK_USER_ID__/$E2E_CLERK_USER_ID/g" tests/e2e/setup/seed-dev.sql > .wrangler/e2e-seed.sql
--   wrangler d1 execute <db> --env preview --remote -c apps/query/wrangler.toml --file .wrangler/e2e-seed.sql
-- __E2E_CLERK_USER_ID__ is replaced at run time; the real Clerk user id is never committed.
-- Write keys are public by design (display_key holds the plaintext, _context.md), so they may be
-- committed here. They were made with tests/e2e/setup/make-key.ts; the same plain values go into
-- the E2E_WRITE_KEY / LOAD_WRITE_KEY secrets. created_at is epoch milliseconds (2025-12-08).

-- project e2e: E2E_PROJECT_ID = prj_E2E00000000000000000000A
INSERT OR IGNORE INTO projects (id, name, hmac_secret, created_by, created_at)
  VALUES ('prj_E2E00000000000000000000A', 'e2e', lower(hex(randomblob(32))), '__E2E_CLERK_USER_ID__', 1765152000000);
INSERT OR IGNORE INTO api_keys (id, kind, project_id, name, hash, display_key, key_prefix, environment, allowed_origins, created_at)
  VALUES ('key_E2E00000000000000000000A', 'write', 'prj_E2E00000000000000000000A', 'e2e write key',
          'f177f27ac821bfad7e86acfc9987db85a90117c28801053e6b4f173b1c58478d',
          'wk_live_xZ3DiyzBk47AyCIoqBITNF2cbGxf48Yj', 'wk_live_xZ3D', 'production', NULL, 1765152000000);
INSERT OR IGNORE INTO members (project_id, user_id, role, created_at)
  VALUES ('prj_E2E00000000000000000000A', '__E2E_CLERK_USER_ID__', 'owner', 1765152000000);

-- project load: LOAD_PROJECT_ID = prj_LOAD0000000000000000000A
INSERT OR IGNORE INTO projects (id, name, hmac_secret, created_by, created_at)
  VALUES ('prj_LOAD0000000000000000000A', 'load', lower(hex(randomblob(32))), '__E2E_CLERK_USER_ID__', 1765152000000);
INSERT OR IGNORE INTO api_keys (id, kind, project_id, name, hash, display_key, key_prefix, environment, allowed_origins, created_at)
  VALUES ('key_LOAD0000000000000000000A', 'write', 'prj_LOAD0000000000000000000A', 'load write key',
          '2f14e2ca4f0cf1e35a03cd1fbdfde9db171854340387ebea5760f933570b1a53',
          'wk_live_HOp1kQE5ofCsNED4LpYUmkZjMmFnHOW8', 'wk_live_HOp1', 'production', NULL, 1765152000000);
INSERT OR IGNORE INTO members (project_id, user_id, role, created_at)
  VALUES ('prj_LOAD0000000000000000000A', '__E2E_CLERK_USER_ID__', 'owner', 1765152000000);
