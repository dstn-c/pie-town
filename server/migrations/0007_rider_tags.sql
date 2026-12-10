-- Riders are known by a random tag ("Rider 3F9A"), not their Strava name (PLAN §5b,
-- Decisions 2026-12-09). Scrub names and raw Strava athlete ids already stored.

-- History lines like "rider Dustin T. (#4), …" → "Rider #4, …" (deleted accounts: "a rider (name removed)")
UPDATE changes SET by = COALESCE(
  (SELECT replace(changes.by, 'rider ' || u.name || ' (#' || u.id || ')', 'Rider #' || u.id) FROM users u
   WHERE u.name IS NOT NULL AND instr(changes.by, ' (#' || u.id || ')') > 0),
  substr(changes.by, 1, instr(changes.by, 'rider ') - 1) || 'a rider (name removed)')
WHERE by LIKE '%rider %(#%)%';
UPDATE stops SET updated_by = COALESCE(
  (SELECT replace(stops.updated_by, 'rider ' || u.name || ' (#' || u.id || ')', 'Rider #' || u.id) FROM users u
   WHERE u.name IS NOT NULL AND instr(stops.updated_by, ' (#' || u.id || ')') > 0),
  substr(stops.updated_by, 1, instr(stops.updated_by, 'rider ') - 1) || 'a rider (name removed)')
WHERE updated_by LIKE '%rider %(#%)%';

-- Labels that carried the Strava athlete id ("rider:strava:1234567").
UPDATE stops SET updated_by = 'rider import' WHERE updated_by LIKE 'rider:strava:%';
UPDATE route_versions SET published_by = 'rider' WHERE published_by LIKE 'rider:strava:%';
UPDATE routes SET created_by = 'user:' || owner_id WHERE owner_id IS NOT NULL;

-- The tag, and no more names. provider_id becomes a keyed hash of the athlete id at each
-- rider's next sign-in (src/strava.ts athleteKey); the raw id moves inside the encrypted tokens.
ALTER TABLE users ADD COLUMN tag TEXT;
UPDATE users SET tag = 'Rider ' || upper(hex(randomblob(2))), name = NULL;
CREATE UNIQUE INDEX users_tag ON users (tag);
