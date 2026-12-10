-- Public contributor accounts (PLAN §5b phase 3). Moderators still use Cloudflare Access.
CREATE TABLE users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  provider    TEXT NOT NULL,              -- 'strava'
  provider_id TEXT NOT NULL,              -- athlete id
  name        TEXT,
  tokens      TEXT,                       -- provider OAuth tokens, AES-GCM encrypted (src/strava.ts)
  blocked     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  last_seen   TEXT,
  UNIQUE (provider, provider_id)
);

-- Sign-in sessions: the cookie holds a random token; only its SHA-256 is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- Routes added by riders belong to them (NULL = added by a moderator).
ALTER TABLE routes ADD COLUMN owner_id INTEGER REFERENCES users(id);
CREATE INDEX routes_owner ON routes (owner_id);
