-- Change feed (PLAN Decisions 2026-12-09): each route's last published entries, and the
-- version each one last changed in, so Karoos can fetch "what changed since version N"
-- over the phone link instead of the whole file.
CREATE TABLE route_entries (
  route_id   TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  poi_id     TEXT NOT NULL,
  entry      TEXT,                 -- the POI's JSON in the route file; NULL = removed
  changed_in INTEGER NOT NULL,     -- version that added, changed or removed it
  PRIMARY KEY (route_id, poi_id)
);
CREATE INDEX route_entries_changed ON route_entries (route_id, changed_in);

-- First version whose entries are tracked. Changes are only complete from this version on.
ALTER TABLE routes ADD COLUMN delta_base INTEGER;
