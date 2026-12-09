-- Migration 0001_init
-- v0 tables only: projects, members, api_keys, user_cache (T07). Conventions: packages/db/README.md.

CREATE TABLE projects (
  id           TEXT PRIMARY KEY CHECK (id LIKE 'prj\_%' ESCAPE '\'),
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  hmac_secret  TEXT NOT NULL CHECK (length(hmac_secret) = 64),   -- 32 random bytes, lowercase hex; key for AE distinctIdHash (T12, doc 07 section 4). Never returned by any API.
  created_by   TEXT NOT NULL,                                     -- Clerk user id of the creator
  created_at   INTEGER NOT NULL,
  deleted_at   INTEGER                                            -- soft delete; NULL = live
);

CREATE TABLE members (
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,                                      -- Clerk user_...
  role        TEXT NOT NULL CHECK (role IN ('owner','admin','viewer')),   -- admin unused until v1 (T43) but allowed now (doc 06 section 4)
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX members_user_id ON members(user_id);

CREATE TABLE api_keys (
  id               TEXT PRIMARY KEY CHECK (id LIKE 'key\_%' ESCAPE '\'),
  kind             TEXT NOT NULL CHECK (kind IN ('write','server','pat')),
  project_id       TEXT REFERENCES projects(id) ON DELETE CASCADE, -- required for write/server; NULL for pat
  user_id          TEXT,                                           -- Clerk user who owns a pat; NULL for write/server
  name             TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 80),
  hash             TEXT NOT NULL UNIQUE CHECK (length(hash) = 64), -- sha256Hex(full key), lowercase hex
  display_key      TEXT,                                           -- full key, write keys only (public by design, doc 06 section 5)
  key_prefix       TEXT NOT NULL,                                  -- first 12 chars of the key, for lists and logs
  environment      TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production','staging','development')),
  allowed_origins  TEXT,                                           -- JSON array of origin strings; NULL or '[]' = any
  scopes           TEXT,                                           -- JSON array, pat only (T43)
  created_by       TEXT,                                           -- Clerk user id; NULL for seed rows
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER,
  revoked_at       INTEGER,
  CHECK ((kind IN ('write','server') AND project_id IS NOT NULL AND user_id IS NULL)
      OR (kind = 'pat' AND user_id IS NOT NULL AND project_id IS NULL)),
  CHECK (display_key IS NULL OR kind = 'write')
);
CREATE INDEX api_keys_project ON api_keys(project_id, kind);
CREATE INDEX api_keys_user ON api_keys(user_id) WHERE user_id IS NOT NULL;

CREATE TABLE user_cache (
  user_id     TEXT PRIMARY KEY,                                   -- Clerk user_...
  email       TEXT,
  name        TEXT,
  image       TEXT,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER                                             -- set on user.deleted; email/name/image nulled (T17)
);
