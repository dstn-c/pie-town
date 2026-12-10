-- Precomputed route-file entries per stop and hours window, so Publish only stitches strings
-- together (Workers Free allows 10 ms of CPU per request; expanding 200+ stops' hours at
-- publish time would not fit). Rebuilt when a stop is saved; missing ones are filled in
-- small batches by POST /api/routes/:id/prepare before publishing.
CREATE TABLE stop_fragments (
  stop_id      TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
  window_start INTEGER NOT NULL,   -- UTC epoch minutes; 0/0 = route without race dates
  window_end   INTEGER NOT NULL,
  json         TEXT NOT NULL,      -- the POI object without id / routeMile / detourM
  built_at     TEXT NOT NULL,
  PRIMARY KEY (stop_id, window_start, window_end)
);
