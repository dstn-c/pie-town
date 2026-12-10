-- Routes added from a GPX on the website (PLAN §5b phase 2): keep the simplified track
-- (for a map and for re-finding stops later) and who added it.
ALTER TABLE routes ADD COLUMN track TEXT;          -- JSON [[lat, lon], ...], simplified
ALTER TABLE routes ADD COLUMN length_mi REAL;
ALTER TABLE routes ADD COLUMN created_by TEXT;
ALTER TABLE routes ADD COLUMN created_at TEXT;
