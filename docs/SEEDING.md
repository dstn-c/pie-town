# Seeding Stop Maps and Community Resupply Data

This guide covers two seeding workflows for Pie Town:

1. **Expanding the `/tiles/v2/` stop map** to additional states or regional presets so `/admin/` (**+ Add route**), `/my/` (Strava/GPX import), and the Karoo offline tile lookup cover routes outside the initial Tour Divide corridor.
2. **Seeding community resupply waypoints** (CSV spreadsheets or GPX waypoint exports from Bikepacking.com / RideWithGPS) into the route JSON and Cloudflare D1 database.

---

## 1. Expanding `/tiles/v2/` to Additional States & Presets

The website and Karoo read quarter-degree (`0.25° × 0.25°`) OpenStreetMap stop tiles served from Cloudflare R2 (`pie-town-tiles` under `v2/`) and staged locally under `server/.tiles/v2/` (`<cell>.json`, `index.json`, `squares.txt`, `parts/`, and `hours/`). Currently the tiles only cover regions whose `.geojsonseq` extracts were built into `server/.tiles/v2/` and uploaded to R2. Routes passing outside covered cells trigger an `"outside the stop map"` warning.

### Prerequisites

- **Node.js `>= 22.6`** (runs TypeScript directly via `--experimental-strip-types`).
- **`osmium` (`osmium-tool`)** on `PATH`:
  - Linux: `apt install osmium-tool`
  - macOS: `brew install osmium-tool`
  - Windows: `conda install -c conda-forge osmium-tool` (or run inside WSL)
- Behind an HTTPS proxy, set `NODE_USE_ENV_PROXY=1` so Node's `fetch` uses it.

### Step 1: Extract Geofabrik OSM regions in `tools/prep`

Inspect the available North America regional presets:

```sh
cd tools/prep
npm install
npm run extract -- --list-presets
```

Built-in presets (paths under `https://download.geofabrik.de/north-america/`):

- `tour-divide`: `canada/alberta`, `canada/british-columbia`, `us/montana`, `us/idaho`, `us/wyoming`, `us/colorado`, `us/new-mexico`
- `western-us`: `canada/british-columbia`, `canada/alberta`, `us/washington`, `us/oregon`, `us/california`, `us/nevada`, `us/idaho`, `us/montana`, `us/wyoming`, `us/utah`, `us/arizona`, `us/colorado`, `us/new-mexico`
- `pacific-coast`: `canada/british-columbia`, `us/washington`, `us/oregon`, `us/california`
- `southwest`: `us/utah`, `us/arizona`, `us/colorado`, `us/new-mexico`
- `colorado-trail`: `us/colorado`

Download and filter a preset (for example, `western-us`):

```sh
npm run extract -- --preset western-us
```

You can also add individual Geofabrik North America paths with `--region` (repeatable), or use a local `.osm.pbf` with `--pbf`:

```sh
npm run extract -- --region us/texas --region us/oklahoma
npm run extract -- --pbf path/to/custom-area.osm.pbf
```

Each region downloads `<region>-latest.osm.pbf` into `tools/prep/.cache/geofabrik/` (verified against Geofabrik's `.md5`, cached for `--max-age` days, default `7`), runs `osmium tags-filter` for the resupply tags in `tools/prep/src/tags.ts`, and writes `tools/prep/.cache/osm/<region>.geojsonseq` plus `SOURCES.txt`.

### Step 2: Cut `/tiles/v2/` from the extracts

On **Windows**, run `server/tiles.bat`, which installs `tools/prep` dependencies if needed and runs:

```bat
npm run tiles -- --all --from "%~dp0..\..\pie-town\tools\prep\.cache\osm"
```

Or run the tile builder directly from `tools/prep/` on any OS:

```sh
cd tools/prep
npm run tiles -- --all
```

To build tiles from specific files instead of every `.geojsonseq` in `.cache/osm/`:

```sh
npm run tiles -- --osm .cache/osm/us_colorado.geojsonseq --osm .cache/osm/us_utah.geojsonseq
```

`tiles-cli.ts` replaces `server/.tiles/` (preserving `.r2-uploaded*.json` manifests) and writes `server/.tiles/v2/<cell>.json` and `server/.tiles/v2/index.json` (recording covered cells and `sources` from `SOURCES.txt`).

### Step 3: Split Karoo tile pieces, precompute hours, and upload to R2

On **Windows**, run `server/tiles-upload.bat`. It performs all tile metadata and R2 upload steps in order:

1. Runs `node scripts\squares-list.mjs` to write `server/.tiles/v2/squares.txt` and split any square over `80,000` bytes into `server/.tiles/v2/parts/<square>.<n>.json` (for the Karoo's 100 KB payload cap).
2. Runs `node --experimental-strip-types --no-warnings scripts\hours-spans.ts` to write 120-day precomputed `open`/`openUnknown` spans into `server/.tiles/v2/hours/<square>.json` for complex `opening_hours` rules (seasons, sunrise/sunset, holidays) that the Karoo's simple parser cannot evaluate directly.
3. Runs `node scripts\regions.mjs` to write `server/.tiles/v2/regions.json`.
4. Runs `node scripts\upload-tiles.mjs` to incrementally upload only new or changed files to R2 `pie-town-tiles/v2/`.

Code deploys run separately via `server/update.bat` (`npx wrangler pages deploy --branch main`), uploading only the ~35 static site files in `server/public/`.

On **macOS / Linux**, run the equivalent steps in `server/`:

```sh
cd server
npm install
node scripts/squares-list.mjs
node --experimental-strip-types --no-warnings scripts/hours-spans.ts
node scripts/regions.mjs
node scripts/upload-tiles.mjs
```

> **Note:** Always deploy production with `--branch main` so Wrangler updates `pie-town-routes.pages.dev` rather than creating a preview deployment.

---

## 2. Seeding Community GPX / CSV Resupply Waypoints into D1

OSM often lacks backcountry water caches, seasonal ranch stores, or rider-verified notes. You can merge community resupply datasets into a route with `tools/prep` (`--community`) and load them into D1 with `server/scripts/seed.ts`.

### Step 1: Build the route JSON with `--community`

From `tools/prep/`, pass one or more `--community <file>` flags alongside `--gpx` and your `--osm` extracts. `--community` accepts both `.gpx` waypoint files and `.csv` spreadsheets:

```sh
cd tools/prep
npm run prep -- \
  --gpx path/to/route.gpx \
  --route-id tour-divide-2027 \
  --osm .cache/osm/*.geojsonseq \
  --community path/to/bikepacking-pois.gpx \
  --community path/to/resupply-sheet.csv \
  --race-start 2027-06-11
```

Optional: pass `--overrides out/<route-id>.calls.csv` to apply phone-call checklist edits on top. Effective hours priority is:

`--overrides` > `--community` > OSM

#### How `--community` handles GPX waypoints (Bikepacking.com / RideWithGPS)

When `--community` points to a `.gpx` (or `.gpx.xml`) file, `gpx-pois.ts` converts `<wpt>` elements (such as RideWithGPS exports with *"POIs as waypoints"*, e.g. Bikepacking.com Tour Divide POI sets):

- **Mapped categories** (from `<cmt>` first, then `<type>`):
  - `water` → `water`
  - `food`, `coffee`, `bar`, `store`, `convenience_store`, `grocery`, `gas` → `food`
  - `shelter`, `lodging` → `lodging`
  - `bike_shop` → `bike`
- **Skipped waypoint types**: `campsite`, `camping`, `summit`, `danger`, `caution`, `info`, `library`, `first_aid`, `rest_area`, `swimming`, `atm`, `generic`, and unnamed waypoints (counts are printed in the CLI report).
- **Description parsing**: US/Canada phone numbers inside `<desc>` are extracted to the phone-call checklist (`out/<route-id>.calls.csv`); remaining `<desc>` text is appended as `GPX POI: <text>` in `notes`.
- **IDs**: Unmatched waypoints added as new POIs get `gpx:<slug>` IDs.

#### How `--community` handles CSV spreadsheets

`community.ts` matches CSV headers loosely (case/punctuation-insensitive):

- `name` (`name`, `store`, `business`, `place`, `location`)
- `lat` / `lon` (`lat`/`latitude`, `lon`/`lng`/`long`/`longitude`) or `mile` (`routemile`, `mile`, `mi`, `miles`)
- `category` (`category`, `type`, `kind` — mapped to `food`, `water`, `lodging`, `bike`)
- `hours` (`hours`, `openinghours`), `verified` (`hoursverifiedat`, `verifiedat`, `verified`, `lastverified`, `checked`, `date`)
- `notes` (`notes`, `note`, `comments`, `comment`), `phone` (`phone`, `phonenumber`, `tel`), `town` (`town`, `city`)
- Valid OSM `opening_hours` strings set `hours` with `hoursSource: "community_sheet"`; non-OSM hours strings (e.g. `"7am-9pm daily"`) are preserved in `notes` as `Sheet hours: ...` and listed in the CLI report for manual cleanup.
- Unmatched rows added as new POIs get `sheet:<slug>` IDs.

#### Matching & corridor behavior

- Existing OSM POIs of the same category are matched by name within `2 km` (or `±2` route miles), by fuzzy word overlap within `500 m`, by same spot within `25 m`, or within `150 m` for `water`.
- Unmatched rows are snapped to the route within a **`5 km`** corridor (wider than the default `1 km` OSM corridor to catch in-town stops), up to `9` passes per route (`#p2`..`#p9`). Rows farther off-route or without coordinates/miles are skipped and listed in the report.

### Step 2: Seed the route JSON into D1 (`server/scripts/seed.ts`)

Run `npm run seed` in `server/`:

```sh
cd server

# Seed local wrangler dev D1:
npm run seed -- ../tools/prep/out/tour-divide-2027.json --local --name "Tour Divide 2027"

# Seed production remote D1:
npm run seed -- ../tools/prep/out/tour-divide-2027.json --remote --name "Tour Divide 2027"
```

Available flags in `server/scripts/seed.ts`:

- `--local` / `--remote`: Target local Wrangler D1 or production D1 (`pie-town`).
- `--name "<display name>"`: Route display name stored in `routes.name` (defaults to `routeId`).
- `--race-start YYYY-MM-DD` / `--race-days N`: Override race window metadata (otherwise derived from `hoursWindow` in the route JSON if `--race-start` was passed to `prep`, else `race_days` defaults to `45`).
- `--sql-only <file>`: Write the generated SQL to `<file>` without executing `wrangler d1 execute`.

On **Windows**, you can also drag a prepared `.json` file onto `server/seed.bat` to run `npm run seed -- "<file>" --remote` and log output to `server/seed.log`.

#### What `seed.ts` preserves in D1

- **`stops`**: Uses `INSERT INTO stops (...) ON CONFLICT(id) DO NOTHING`. New stops (including `gpx:*` and `sheet:*` stops) are added, while **existing stops keep their moderator/rider edits** (`hours`, `notes`, `closed`).
- **`routes` & `route_stops`**: Upserts the `routes` row (`current_version = MAX(routes.current_version, excluded.current_version)`, `changed_since = 1`) and replaces `route_stops` (`route_mile`, `detour_m`, stripping `#pN` pass suffixes to link `stop_id`) from the file.

### Step 3: Publish

Seeding updates D1, not the published route JSON yet. Open `/admin/` (e.g. `https://pietown.bike/admin/` or `http://localhost:8788/admin/` locally) and press **Publish** for the route so `latest.json` and the Karoo route catalog reflect the seeded stops.
