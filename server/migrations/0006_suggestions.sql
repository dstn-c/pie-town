-- Riders' stop edits (PLAN §5b phase 4): suggestions wait for a moderator, a second rider
-- proposing the same thing, or come from a rider a moderator marked trusted.
CREATE TABLE suggestions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  stop_id     TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  fields      TEXT NOT NULL,           -- JSON: validated column values to set
  fingerprint TEXT NOT NULL,           -- hash of the content (hours/notes/closed), for agreement
  comment     TEXT,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected', 'superseded')),
  created_at  TEXT NOT NULL,
  decided_at  TEXT,
  decided_by  TEXT
);
CREATE INDEX suggestions_status ON suggestions (status, stop_id);
CREATE INDEX suggestions_user ON suggestions (user_id, created_at);

ALTER TABLE users ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE changes ADD COLUMN suggestion_id INTEGER;   -- the suggestion this change applied
ALTER TABLE changes ADD COLUMN reverted_by INTEGER;     -- seq of the change that undid this one
