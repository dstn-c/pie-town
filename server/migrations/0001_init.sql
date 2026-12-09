-- Pie Town stop store (PLAN §5, Decisions 2026-12-09: stops are shared data keyed by id).

-- One row per stop: a place in one category. The id is the route file's POI id without a
-- pass suffix (#p2): "osm:node/123", "gpx:creek", or "osm:node/123#water" for the water
-- entry of a store that also has a tap.
CREATE TABLE stops (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  category          TEXT NOT NULL CHECK (category IN ('food', 'water', 'lodging', 'bike')),
  lat               REAL NOT NULL,
  lon               REAL NOT NULL,
  tz                TEXT NOT NULL,
  hours             TEXT,           -- OSM opening_hours syntax, or NULL if unknown
  hours_source      TEXT,           -- osm | phone_call | rider_report | community_sheet
  hours_verified_at TEXT,           -- YYYY-MM-DD
  notes             TEXT,
  closed            INTEGER NOT NULL DEFAULT 0,  -- 1 = permanently/seasonally closed: left out of route files
  updated_at        TEXT NOT NULL,
  updated_by        TEXT
);

-- A route and its publishing settings. Route files are rebuilt from the stops on publish.
CREATE TABLE routes (
  id              TEXT PRIMARY KEY,           -- routeId, e.g. "tour-divide-2027"
  name            TEXT,
  race_start      TEXT,                       -- YYYY-MM-DD; NULL = no hours spans
  race_days       INTEGER NOT NULL DEFAULT 45,
  current_version INTEGER NOT NULL DEFAULT 0,
  changed_since   INTEGER NOT NULL DEFAULT 1  -- 1 = a stop on it changed since the last publish
);

-- Where each stop sits on each route (one row per pass of an out-and-back).
CREATE TABLE route_stops (
  route_id   TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  poi_id     TEXT NOT NULL,                   -- id in the route file, with #p2 etc.
  stop_id    TEXT NOT NULL REFERENCES stops(id),
  route_mile REAL NOT NULL,
  detour_m   REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (route_id, poi_id)
);
CREATE INDEX route_stops_stop ON route_stops (stop_id);

-- Published route files: immutable once written (the Karoo checks bytes + sha256).
CREATE TABLE route_versions (
  route_id     TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  version      INTEGER NOT NULL,
  generated_at TEXT NOT NULL,
  body         TEXT NOT NULL,
  bytes        INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  published_by TEXT,
  PRIMARY KEY (route_id, version)
);

-- Every edit, for the history view and for future change feeds.
CREATE TABLE changes (
  seq     INTEGER PRIMARY KEY AUTOINCREMENT,
  stop_id TEXT NOT NULL,
  at      TEXT NOT NULL,
  by      TEXT,
  field   TEXT NOT NULL,
  old     TEXT,
  new     TEXT
);
CREATE INDEX changes_stop ON changes (stop_id, seq);
