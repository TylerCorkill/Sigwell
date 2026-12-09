-- Local dev seed (T07). Idempotent. Applied by scripts/seed-local.sh, which replaces the owner placeholder.
-- Dev keys are not secrets: write keys are public and this one only works against a local D1.
INSERT OR IGNORE INTO projects (id, name, hmac_secret, created_by, created_at) VALUES ('prj_01JDEV0000000000000000SEED', 'Local dev', '00000000000000000000000000000000000000000000000000000000000000de', '__OWNER_USER_ID__', 1765152000000);
INSERT OR IGNORE INTO members (project_id, user_id, role, created_at) VALUES ('prj_01JDEV0000000000000000SEED', '__OWNER_USER_ID__', 'owner', 1765152000000);
INSERT OR IGNORE INTO api_keys (id, kind, project_id, name, hash, display_key, key_prefix, environment, allowed_origins, created_at) VALUES ('key_01JDEV0000000000000000SEED', 'write', 'prj_01JDEV0000000000000000SEED', 'Local dev web', '588d7625b06a5225bfe2742b989aaf307ef818576c7c251fcfd9e372854f1cc2', 'wk_test_localdev00000000000000000', 'wk_test_loca', 'development', NULL, 1765152000000);
