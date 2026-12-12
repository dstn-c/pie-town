-- Race holds (PLAN §5c): while a race like the Tour Divide is on, riders' fixes to stops on its
-- route are saved but not applied, so every racer works from the same pre-race stop data.
-- Moderators can still apply closures (safety). Held fixes are settled when the window ends.
CREATE TABLE races (
  id          TEXT PRIMARY KEY,                 -- slug, e.g. tour-divide-2027
  name        TEXT NOT NULL,                    -- shown to riders: "Tour Divide"
  route_id    TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  starts_at   TEXT NOT NULL,                    -- ISO time, inclusive
  ends_at     TEXT NOT NULL,                    -- ISO time, exclusive
  released_at TEXT,                             -- when held fixes were settled after the window
  created_at  TEXT NOT NULL
);
CREATE INDEX races_window ON races (starts_at, ends_at);
