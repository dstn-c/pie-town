-- Security review (2026-12-10): keep anonymous reads and one rider's writes cheap.

-- /catalog and /changes read these instead of counting route_stops / route_entries per request.
ALTER TABLE route_versions ADD COLUMN stops INTEGER;
ALTER TABLE route_versions ADD COLUMN last_mile REAL;
UPDATE route_versions SET
  stops = (SELECT COUNT(*) FROM route_entries e WHERE e.route_id = route_versions.route_id AND e.entry IS NOT NULL),
  last_mile = (SELECT MAX(route_mile) FROM route_stops rs WHERE rs.route_id = route_versions.route_id)
WHERE version = (SELECT current_version FROM routes r WHERE r.id = route_versions.route_id);

-- Per-rider daily budgets (src/budget.ts).
CREATE TABLE usage (
  user_id INTEGER NOT NULL,
  day     TEXT NOT NULL,      -- YYYY-MM-DD, UTC
  kind    TEXT NOT NULL,      -- import | prepare | publish | route | strava | suggest
  n       INTEGER NOT NULL,
  PRIMARY KEY (user_id, day, kind)
);
