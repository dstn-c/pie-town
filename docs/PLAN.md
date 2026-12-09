# Resupply ETA — Project Plan & Tracker

> Working name. A Hammerhead Karoo extension (plus prep tool and optional backend) that tells bikepacking / ultra riders **which resupply points will actually be open when they get there**, based on their live position and pace along a loaded route.

**Primary use case:** Tour Divide and similar self-supported routes (long stretches, sparse services, spotty cell coverage).

**Status legend:** `[ ]` todo · `[~]` in progress · `[x]` done · `[-]` dropped

---

## 1. Guiding principles

- **Offline first.** Everything the rider needs mid-ride lives on the Karoo before the start. Connectivity only *improves* data, never required.
- **Zero rider effort mid-ride.** No data entry while riding. Feedback is passive (stop detection) or a single optional button press.
- **Design for being wrong.** Every answer shows confidence/source and the fallback ("if closed, next water 23 mi").
- **Accuracy comes from pre-race prep**, not crowdsourcing mid-race.
- **Cheap when dormant.** Backend must cost ~$0 in the off-season.

---

## 2. Phased roadmap

### v0 — Karoo-only, no backend
Goal: prove the core field is useful on a real long ride.

- [~] Prep script: GPX → OSM POIs along route → editable hours → JSON
- [ ] Host route JSON (static file host, e.g. Cloudflare Pages / R2) and download it over Wi-Fi in the extension — moved from v1 (see Decisions log)
- [ ] Karoo extension reads JSON, computes ETA + open/closed per POI
- [ ] Data field: next open food / next open water
- [ ] Full-screen "resupply ahead" view (list)
- [ ] Field test on a personal long ride

### v1 — Static hosted data file (still no server code)
Goal: "live-ish" updates via a curated file.

- [-] Host route JSON on Cloudflare Pages / R2 — moved to v0
- [ ] Extension checks for newer version when online
- [ ] Manual curation workflow (edit file → publish)

### v2 — Live backend
Goal: automatic updates from riders ahead + tracker feeds.

- [ ] Cloudflare Worker + D1 backend
- [ ] Device event upload (stop events)
- [ ] Route status pull endpoint
- [ ] Tracker-feed stop detection (cron, race windows only)
- [ ] Admin tools for corrections

---

## 3. Pre-race prep tool (web or script)

### 3.1 Route ingest
- [x] Upload / parse GPX (track + optional waypoints)
- [x] Simplify & index route; compute cumulative distance & elevation
- [ ] Support known routes (e.g., Tour Divide) as shared presets

### 3.2 POI discovery
- [x] Fetch POIs within configurable corridor (default ~1 km) — local Geofabrik extract via osmium (`npm run extract`, `--osm`), Overpass optional. First full run 2026-12-09 (see Decisions log)
  - [x] Food: convenience, supermarket, restaurant, cafe, fast_food, fuel (with shop)
  - [x] Water: drinking_water, springs (flagged), campground water
  - [x] Lodging (optional): motel, hotel, campsite
  - [x] Bike shops
- [x] Snap each POI to route → route mile + off-route detour distance
- [x] Dedupe / merge nearby duplicates

### 3.3 Hours
- [x] Parse OSM `opening_hours` (use an open-source parser) — `opening_hours.js` 3.16.0, run against the real library
- [x] Expand hours into UTC open/unknown intervals for a race date window (`opening_hours.js`, evaluated in each POI's tz); extend the §6 schema — `--race-start`/`--race-days`, `src/hours-expand.ts`
- [x] Flag POIs with missing hours
- [~] Manual editing UI for hours (incl. seasonal hours for race dates) — v0: edit the checklist CSV and pass it back with `--overrides` (OSM syntax covers seasonal hours); a real UI later
- [x] Notes field (cash only, closed Mondays, permanently closed, etc.)
- [x] Source + verified date per POI (`osm`, `phone_call`, `rider_report`, `community_sheet`)
- [x] Import from community resupply spreadsheets (CSV)
- [x] Import GPX waypoint POIs (RideWithGPS exports, e.g. Sarah Swallow's Tour Divide set) through the same path — `--community pois.gpx`
- [x] Phone-verification checklist export (list of POIs to call pre-race)

### 3.4 Export
- [x] Route data JSON (schema below)
- [x] Versioning (route id + version + generated_at)
- [~] Load onto Karoo (sideload / download via extension) — prep side and delivery docs in PR #18; extension side to do

---

## 4. Karoo extension

### 4.1 Platform / SDK
- [ ] Project setup on karoo-ext (reuse Effort Fields setup)
- [ ] Subscribe to `OnNavigationState` → loaded route + elevation polyline
  - [ ] Handle known quirk: state delivered on subscribe, not pushed when nav starts later (karoo-ext issue #81) — workaround known (see Decisions log)
- [~] Get distance-along-route / distance-to-destination — approach decided; `RouteDistanceTracker` drafted in PR #17
- [ ] Match loaded Karoo route ↔ downloaded route data (by id or geometry) — no route id exposed; match by name + length + geometry
- [x] Study timklge's RouteGraph extension (open source) for POI/route handling patterns — `docs/research/karoo-side.md` (PR #16)

### 4.2 ETA engine
- [~] Rolling moving pace (configurable window, e.g., last 30–60 min moving) — drafted in PR #17, uncompiled
- [~] Climbing-aware ETA (adjust for remaining elevation gain to POI) — drafted in PR #17, uncompiled
- [~] Optional planned stop/sleep time adjustment — drafted in PR #17, uncompiled
- [~] Time zone handling (routes can cross zones; the Divide stays mostly on Mountain time) — drafted in PR #17, uncompiled

### 4.3 Open/closed logic
- [~] Evaluate hours at ETA (date + weekday + seasonal) — interval lookup drafted in PR #17; seasonal comes from prep-side interval expansion
- [~] Margin states: **Open** / **Tight** (closes within X min of ETA) / **Closed** / **Unknown** — drafted in PR #17, uncompiled
- [~] Factor confidence/source into display — confidence score drafted in PR #17; display is UI work

### 4.4 UI
- [ ] Data field: "Next open food" (name, distance, ETA, status)
- [ ] Data field: "Next water"
- [ ] Graphical field: upcoming resupply strip with open/closed coloring
- [ ] Full-screen list: next N POIs with distance, ETA, hours, notes, confidence
- [ ] Always show fallback ("If closed → next food 61 mi")
- [ ] Alert when approaching a POI that's about to close / already closed
- [ ] Beep patterns (only audio available on K3 built-in buzzer) + on-screen alerts

### 4.5 Passive feedback (v2)
- [ ] Stop detection: within ~50 m of POI, dwell ≥ ~10 min → "likely open"
- [ ] Short stop (< ~2 min) and leave → "possibly closed"
- [ ] Optional one-button "Open? ✓ / ✗" prompt on departure (skippable)
- [ ] Local event queue (persists across reboots)

### 4.6 Sync (v1/v2)
- [ ] Detect connectivity (companion app tether / Wi-Fi)
- [ ] Upload queued events (batched)
- [ ] Pull route status deltas since last sync
- [ ] Show data age ("seen open 2 days ago")
- [ ] Rate-limit sync frequency (avoid D1 free-tier limits)

---

## 5. Backend (v2)

### 5.1 Stack
- **Cloudflare Workers + D1** (scale-to-zero, free tier likely sufficient; $5/mo Paid during race months if needed)
- Cron Triggers for tracker ingestion
- Pages / R2 for static route files and admin UI
- Optional: Hono router

### 5.2 Data model (draft)
- `stores` — id, name, lat, lon, category, hours (OSM syntax), hours_source, hours_verified_at, notes, updated_at
- `routes` — id, name, version, geometry ref
- `route_stores` — route_id, store_id, route_mile, detour_m
- `events` — id, store_id, device_id (anon), observed_at, status (open/closed/likely_open/likely_closed), dwell_min, source (device/tracker/admin)
- `latest_event` — view: newest event per store
- `devices` — anon id, created_at, rate-limit counters

### 5.3 API
- [ ] `POST /events` — batched stop events from devices (validate, dedupe, rate-limit)
- [ ] `GET /status?route=&since=` — changed store status since timestamp
- [ ] `GET /routes/:id` — full route data JSON
- [ ] Admin: edit store hours / notes, mark closed, review flagged reports

### 5.4 Tracker ingestion
- [ ] **Get permission** from Trackleaders / race org before using feeds
- [ ] Poll positions on cron during race windows only
- [ ] Run stop detection against stores → insert `source='tracker'` events

### 5.5 Trust, safety, privacy
- [ ] Never upload raw GPS tracks — only store-level stop events
- [ ] Anonymous device IDs; opt-in to sharing
- [ ] Outlier / spam handling (single device spamming "closed")
- [ ] Weighting: phone-verified > tracker/device consensus > single report > OSM
- [ ] Data retention policy (purge raw device data after processing)

---

## 6. Route data JSON (draft schema)

```json
{
  "routeId": "tour-divide-2027",
  "version": 3,
  "generatedAt": "2027-05-20T00:00:00Z",
  "timezoneStrategy": "per-poi",
  "hoursWindow": [30211200, 30276720],
  "pois": [
    {
      "id": "osm:node/123456",
      "name": "Atlantic City Mercantile",
      "category": "food",
      "lat": 42.49, "lon": -108.73,
      "routeMile": 1612.4,
      "detourM": 120,
      "tz": "America/Denver",
      "hours": "Mo-Su 11:00-20:00",
      "hoursSource": "phone_call",
      "hoursVerifiedAt": "2027-05-10",
      "notes": "Cash preferred",
      "lastStatus": null,
      "open": [[30212220, 30212760], [30213660, 30214200], "…"],
      "openUnknown": []
    }
  ]
}
```

`hoursWindow`, `open` and `openUnknown` are written only with `--race-start`.
All are `[start, end)` pairs in UTC epoch minutes. `open` lists merged open
spans inside the window; `openUnknown` lists spans the hours mark as unknown
(they win over `open`). Both are `null` when a POI has no hours or its hours
can't be evaluated. Outside the window the answer is Unknown.

---

## 7. Open questions / decisions

- [ ] Project name
- [x] Prep tool: CLI script first, or web app from the start? → CLI first (see Decisions log)
- [x] How does extension receive route JSON in v0 (sideload file vs. URL download)? → Wi-Fi URL download; adb for development (see Decisions log)
- [~] Route matching: require using our GPX, or match any loaded route geometrically? → Karoo exposes no route id; match by name + length, confirm by geometry
- [ ] Pace model: simple rolling average vs. something smarter (fatigue, night riding)
- [ ] Tour Divide rules check (self-support) — is using this tool OK?
- [ ] Monetization: free / donation / paid phone-verification for popular routes?
- [x] Karoo 2 support, or Karoo 3 only? → both (karoo-ext supports both)
- [ ] How does the rider choose/enter the route download URL on the Karoo (default base URL + route picker, settings screen, QR)?
- [ ] Race date window for hour intervals: CLI flag per run, or stored per route?

## 8. Decisions log

| Date | Decision | Notes |
|------|----------|-------|
| 2026-12-08 | Offline-first, phased v0 → v1 → v2 | Start Karoo-only |
| 2026-12-08 | OSM/Overpass as base POI source | Google Places caching/ToS unsuitable for offline |
| 2026-12-08 | Cloudflare Workers + D1 for backend | Scale to zero; avoid Supabase free-tier pausing |
| 2026-12-08 | Prep tool is a CLI first, in TypeScript on Node 22, at `tools/prep/` | Same language as the v2 Worker backend, so schema types and hours logic can be shared; uses `opening_hours.js`, the reference OSM hours parser; runs on Windows; can grow into a web app on Cloudflare Pages |
| 2026-12-08 | Prep libraries: only `opening_hours` (hours validation) and `@photostructure/tz-lookup` (offline per-POI tz). GPX parsing and geometry (haversine, Douglas–Peucker, nearest-point-on-segment, grid index) are small in-house modules; tests use `node:test`; TS runs via Node type stripping, no build step | Revised from togeojson/turf/vitest: fewer dependencies, and the core pipeline runs and tests with no `npm install` |
| 2026-12-08 | Overpass: query a simplified route as `around` polylines in ~50 km chunks, run sequentially with backoff, and cache responses on disk by query hash | One long-route query times out; the cache (keyed by query only, not endpoint) makes reruns offline and polite to the public instance; fixtures make tests offline |
| 2026-12-08 | Snapping uses the full-resolution track: `routeMile` = cumulative distance at the nearest point, `detourM` = straight-line POI ↔ snap point | Simple v0; road-network detour later. A POI passed twice (out-and-back) gets one entry per pass if the closest approaches are > 5 mi apart along the route; the extra entries get id suffix `#p2`, `#p3`… |
| 2026-12-08 | Dedupe: same category within 50 m and matching normalized name → merge, preferring the element that has `opening_hours` | Catches node + building-way duplicates |
| 2026-12-08 | Output follows §6 exactly; `id` = `osm:<type>/<id>` (plus `#<category>` when one OSM element yields several categories, e.g. a campground with water); `hoursSource` = `osm` when tagged, else `null`; `version` = given by `--version` or previous file's version + 1 | Any schema additions go through this log first |
| 2026-12-08 | v0 hours editing: the phone-call checklist CSV (`out/<route-id>.calls.csv`) is also the overrides file (`--overrides`). Blank = no change; edits are keyed by id without the pass suffix; the next checklist is pre-filled with all edits; `closed=yes` removes the POI from the JSON but keeps it on the checklist | One file to call from and edit in Excel/Sheets; nothing gets lost between rounds |
| 2026-12-08 | Hours priority: overrides (default source `phone_call`) > community sheet (`community_sheet`) > OSM | Matches §5.5 weighting |
| 2026-12-08 | Community sheets: loose column names; match = same category + name match within 2 km (or ±2 mi); unmatched rows become `sheet:<slug>` POIs (≤ 5 km from route, or placed at their mile); hours not in OSM syntax go to notes and the report, never into `hours` | The Karoo can only evaluate OSM syntax |
| 2026-12-08 | Out-and-back pass detection uses only route within 1 km of the closest approach | A wide search radius (e.g. 5 km for sheet stores) would otherwise merge both passes |
| 2026-12-08 | Pie Town stays a separate extension (not a RouteGraph fork or contribution). Reuse RouteGraph patterns with Apache-2.0 attribution: Flow wrappers, distance along route and reroute handling, POI snapping, approach-alert service, Glance views. Don't reuse its `OpeningHours.kt` | RouteGraph already has ETA and hours at POIs, but it has no curated or verified hours, confidence, or resupply framing (Tight, fallback). See `docs/research/karoo-side.md` |
| 2026-12-08 | Hours on the Karoo: the prep tool precomputes each POI's `opening_hours` into UTC open/unknown intervals for a race date window, using `opening_hours.js` evaluated in the POI's tz. The raw string is kept for display. Outside the window → Unknown. No OSM parser on the device | JVM evaluators only parse, or miss PH/seasons, or are abandoned. Costs: bigger JSON, and a re-run if dates change. Schema extension to be added to §6 when built |
| 2026-12-08 | v0 route delivery: the extension downloads the route JSON over Wi-Fi from a static host with its own HTTP client (e.g. OkHttp), validates it, then renames it into `files/routes/<routeId>.v<version>.json`. `adb push` to the same folder is for development only. Hosting moves from v1 to v0 | Companion App sideload is APK-only. karoo-ext `MakeHttpRequest` caps bodies at 100 KB, so it's kept for small v1/v2 updates. Download happens before the ride, so offline-first holds |
| 2026-12-08 | Support Karoo 2 and Karoo 3 (karoo-ext 1.1.9, minSdk 26) | Hammerhead supports extensions on both. Test the #81 workaround on K2 |
| 2026-12-08 | Route matching: `NavigatingRoute` has no route id → match by `name` + `routeDistance` tolerance, confirmed by geometry | |
| 2026-12-08 | Distance along route = `routeDistance − DISTANCE_TO_DESTINATION` while on route with no rejoin; otherwise hold the last value. Reverse the polyline when `reversed` | RouteGraph pattern |
| 2026-12-08 | karoo-ext #81 workaround: re-subscribe `OnNavigationState` when ON_ROUTE goes 0→1 | Issue open, no maintainer response |
| 2026-12-08 | Karoo core logic is a standalone Kotlin/JVM module `karoo/core` (stdlib + java.time). The extension includes it via `includeBuild`. `HoursEvaluator` takes an opaque key, so the core doesn't depend on the schema field | PR #17 |
| 2026-12-08 | ETA draft defaults: pace from the last 45 min of moving time; climbing at 600 m/h with no descent credit; 4 m/s fallback until 10 min of moving data. Tight = closes within 30 min of ETA. Unknown never counts as open. Confidence = source weight × age factor (phone_call > device/tracker > community_sheet > rider_report > osm) | Defaults to tune in the field test |
| 2026-12-08 | Device file name `<routeId>.v<version>.json`, compact JSON. The extension uses the highest version that validates and matches its name. Writers write `.tmp` then rename | `pickNewest()` in `tools/prep/src/export.ts` (PR #18) is the reference |
| 2026-12-08 | Static hosting layout (Cloudflare Pages, or R2): `<base>/<routeId>/latest.json` manifest `{routeId, version, generatedAt, file, bytes, sha256}` (`no-cache`) + immutable `<routeId>.v<N>.json`; plain JSON, compressed by the CDN. The extension downloads to `getExternalFilesDir("routes")`, checks bytes + SHA-256 and validates before renaming, and keeps 2 versions | `export-cli --publish-dir` writes the tree and `_headers` and refuses to reuse a version number (PR #18) |
| 2026-12-08 | Provisional applicationId `io.github.dstnc.pietown` | Change in `export.ts` and the sideload scripts when the Android project exists |
| 2026-12-08 | Size budget with precomputed hours: ≤ 10 MiB raw / ≤ 1.5 MiB gzipped per route | Synthetic estimate. Measure parse time on the Karoo before the field test |
| 2026-12-09 | Precomputed-hours fields: route-level `hoursWindow` + per-POI `open` / `openUnknown`, `[start, end)` UTC epoch-minute pairs; `null` = no hours or not evaluable (Unknown). Window = 00:00 UTC on `--race-start` to 12:00 UTC after the last day (`--race-days`, default 45). Open spans rounded inwards, unknown spans outwards | One window per route instead of per POI (the research draft) saves space; the Kotlin loader passes it to each `HoursIntervals`. PR #18's validator needs these keys added when merged |
| 2026-12-09 | opening_hours.js is evaluated per POI zone by setting `process.env.TZ` at runtime (POIs grouped by tz, original TZ restored); coordinates are passed as strings; PH country comes from the zone (us/ca/mx), no state | Verified: Node applies runtime TZ changes; numeric lat/lon silently gives 06:00/18:00 sunrise/sunset. State-only holidays are missed — acceptable for v0 |
| 2026-12-09 | Measured size (synthetic 2,500 POIs, 10 hours patterns): 45 days 3.5 MiB pretty / 2.3 MiB compact; 60 days 4.3 / 2.9 MiB; expansion ≈ 1 s | Well under the 10 MiB budget. Real data will gzip worse than the synthetic set |
| 2026-12-09 | POI source: Geofabrik region extracts, filtered with `osmium tags-filter` and exported as GeoJSONSeq (`npm run extract`), read by `prep --osm`. Overpass stays as an optional source. One tag list (`src/tags.ts`) drives both | overpass-api.de banned a single small query and asks automated users to self-host; mirrors were broken. osm2pgsql/PostGIS is too heavy for a tool run a few times a year and doesn't help the D1 backend. Extracts are daily-fresh and repeatable. osmium is an external binary (apt/brew/conda) |
| 2026-12-09 | Overpass replies with an `error` field, a ban/quota/runtime `remark`, no `elements`, or non-JSON throw and are never cached | They come back as HTTP 200; treating them as empty results would silently drop every stop on that chunk |
| 2026-12-09 | First full Tour Divide run (2026 TopoFusion track, 2,692 mi; Geofabrik extracts of 2026-12-09; race start 2027-06-11): 1,023 POIs (food 553, water 72, lodging 379, bike 19), 212 with hours, 739 food/lodging/bike missing hours; 690 KB JSON; prep 3 s. Extract on Windows: 2.4 GB of downloads (BC 1.25 GB) → 56 MB filtered, ~35 min at ~1.2 MB/s | OSM water coverage is thin (72 points vs 178 water waypoints in Sarah Swallow's POI set), so rider-curated POIs are the next source to add. Longest food gap: Pie Town → Silver City, 168 mi |
| 2026-12-09 | GPX waypoints are a community source (`--community x.gpx`, ids `gpx:<slug>`). RWGPS `cmt`/`type` → category; campsites, summits, danger, info, ATMs and generic points skipped; phone from `<desc>` → checklist, rest of `<desc>` → notes (free-text hours are never put in `hours`) | Swallow's 2026 POI set (bikepacking.com) is the best free rider-curated list; RWGPS's own POI export needs a paid plan. Dispersed campsites would add ~70 hours-less "calls" |
| 2026-12-09 | Community matching widened: exact/substring name ≤ 2 km; word-overlap name ≤ 500 m (filler words like store/cafe/inn ignored; > half the identifying words shared); same category ≤ 25 m regardless of name; water ≤ 150 m regardless of name. A differing name is kept as `Also listed as "…"`. `normalizeName` folds `'s` | Swallow vs OSM on the Tour Divide: 82 → 115 matched; the 24 remaining adds within 250 m of a same-category OSM POI are different businesses. Result: 1,262 POIs (food 596, water 239, lodging 406, bike 21), 773 KB; longest water gap 140 mi |

---

## 9. Related idea backlog (separate projects)

- **Voice encouragement on the Karoo** — family records messages, triggered by mile/location. Audio only via Bluetooth headphones paired to Karoo (built-in speaker = buzzer only); on-screen text fallback.
- **Pledge-on-completion challenges** — self-set goals verified via Strava, supporters pledge and are charged only on success.
- **Everesting / lap pacing field** — laps remaining, avg lap time, projected finish, lap decay.
- **Effort-based fueling prompts** — kJ + temperature-driven reminders.
- **Bail-out / "distance to help" field** — nearest road, town, known cell coverage.
- **Family-friendly dot-watching page** — plain-language rider status; pairs with voice messages.
- **Ultra sleep planner**, **supported-ultra crew coordination app**, **race report generator**.
