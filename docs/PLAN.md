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

- [x] Prep script: GPX → OSM POIs along route → editable hours → JSON
- [x] Host route JSON (static file host, e.g. Cloudflare Pages / R2) and download it in the extension — moved from v1 (see Decisions log); live on Cloudflare Pages `pie-town-routes`, over Wi-Fi or the phone
- [~] Karoo extension reads JSON, computes ETA + open/closed per POI
- [~] Data field: next open food / next open water
- [ ] Full-screen "resupply ahead" view (list)
- [ ] Field test on a personal long ride

### v1 — Static hosted data file (still no server code)
Goal: "live-ish" updates via a curated file.

- [-] Host route JSON on Cloudflare Pages / R2 — moved to v0
- [x] Extension checks for newer version when online
- [ ] Manual curation workflow (edit file → publish)

### v2 — Live backend
Goal: automatic updates from riders ahead + tracker feeds.

- [~] Cloudflare Worker + D1 backend — `server/` (PR #23): Pages Functions + D1 on `pie-town-routes`; stop store, admin, publish
- [ ] Device event upload (stop events)
  - [ ] Rider open/closed report: stopped ≥ 3 min within ~150 m of a POI → one-tap "open? ✓ / ✗" on the Resupply field (or a bonus action); infer "probably open" from a long stop. Queue on device, upload small reports via `MakeHttpRequest` when connected; store-level only, never the GPS track. Server keeps them as `rider_report` with time-decaying confidence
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
- [x] Load onto Karoo (sideload / download via extension) — route picker downloads over the phone (§5b phase 1); adb for development

---

## 4. Karoo extension

### 4.1 Platform / SDK
- [x] Project setup on karoo-ext (reuse Effort Fields setup)
- [~] Subscribe to `OnNavigationState` → loaded route + elevation polyline
  - [~] Handle known quirk: state delivered on subscribe, not pushed when nav starts later (karoo-ext issue #81) — workaround in ResupplyTracker (see Decisions log)
- [~] Get distance-along-route / distance-to-destination — `routeDistance − DISTANCE_TO_DESTINATION` in ResupplyTracker; needs a ride test
- [ ] Match loaded Karoo route ↔ downloaded route data (by id or geometry) — **decided: geometry, any route** (see Decisions 2026-12-09)
  - [ ] Decode `NavigatingRoute.routePolyline` (precision 5) and place stops on it on the device (route mile + detour, out-and-back passes), same math as the prep tool's corridor step; port and share tests
  - [ ] Fetch stops for the route's corridor (bbox / tiles around the polyline) instead of a per-route file; cache by stop id, works offline after
  - [ ] Keep per-route files as an option for curated race lists (a list of stop ids on the shared data)
- [x] Study timklge's RouteGraph extension (open source) for POI/route handling patterns — `docs/research/karoo-side.md` (PR #16)

### 4.2 ETA engine
- [~] Rolling moving pace (configurable window, e.g., last 30–60 min moving) — in `:core`, unit-tested; needs a ride test
- [~] Climbing-aware ETA (adjust for remaining elevation gain to POI) — in `:core`, unit-tested; needs a ride test
- [~] Optional planned stop/sleep time adjustment — drafted in `:core`
- [~] Time zone handling (routes can cross zones; the Divide stays mostly on Mountain time) — hours are precomputed to UTC spans per stop's zone

### 4.3 Open/closed logic
- [~] Evaluate hours at ETA (date + weekday + seasonal) — UTC open/unknown spans from the prep tool or server
- [~] Margin states: **Open** / **Tight** (closes within X min of ETA) / **Closed** / **Unknown** — in `:core` (ResupplySummary); needs a ride test
- [~] Factor confidence/source into display — confidence score drafted in `:core`; display is UI work

### 4.4 UI
- [~] Data field: "Next open food" (name, distance, ETA, status)
- [~] Data field: "Next water"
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

### 5.2 Data model (draft; as built in `server/migrations/0001_init.sql`: `stops`, `routes`, `route_stops`, `route_versions`, `changes`)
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
- [ ] Stop store keyed by stop id (`osm:node/…`, `gpx:…`), not by route: hours, notes, closed flag, rider reports, versioned
- [ ] `GET /stops?bbox=…` (or tiles) and `GET /stops/changes?since=<version>&ids=…|bbox=…` for small deltas — per-route `GET /<route>/changes?since=N` done (PR #23); per-area version waits for on-device matching
- [~] Admin: edit store hours / notes, mark closed, review flagged reports — edit / closed / history / publish built (PR #23); flagged reports wait for device events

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

## 5b. Product direction: crowdsourced route workspace (decided 2026-12-09)

Anyone can plan a route on the website, Pie Town finds the stops along it, and every rider's
hours edits, notes and closure flags land in the shared stop store, so riders planning other
routes through the same towns benefit. Riders follow their routes on the Karoo with no USB.

### Phase 1 — Route catalog on the Karoo
- [x] `GET /catalog`: published routes (id, name, version, size, stops, race dates)
- [x] Karoo status screen: pick a route from the catalog; download and follow it (tested on the k24 over the phone: Tour Divide, 518 kB in 6 parts, ~3 min)
- [x] Large files over the phone link: chunked downloads (≤ 90 kB per request), verified by size + SHA-256
- [x] OpenStreetMap attribution on the Karoo screen, admin page and site ("© OpenStreetMap contributors", ODbL)

### Phase 2 — Stops by map area; add a route from a GPX
- [x] Regional stop store from Geofabrik extracts, published as map tiles (one small file per area): `npm run tiles` / `tiles.bat` → `server/public/tiles/v1` (Tour Divide states: 71k stops, 1,144 half-degree tiles, 11 MB)
- [x] Corridor matching in the browser (the prep tool's own TypeScript, bundled to `admin/match.js`), so a route can be added from just a GPX: **+ Add route** on the admin page (Tour Divide: same 943 OSM stops as the CLI, 0.8 s)
- [ ] On-device matching on `routePolyline` (see §4) uses the same tiles

### Phase 3 — Public sign-in and "Add a route"
- [~] Contributor accounts in the app (Strava OAuth first: list routes + GPX export; RideWithGPS; email). Cloudflare Access stays as the moderator login (its free plan stops at 50 users)
  - [x] Strava sign-in (`/auth/strava/*`), sessions, encrypted tokens, sign out, delete account (disconnects Strava, deletes their routes)
  - [ ] Strava app capacity: new apps allow only the owner until Strava approves more athletes
  - [ ] RideWithGPS sign-in (needs their API approval); email sign-in (needs an email sender)
- [x] "Add a route": from Strava or GPX upload on **/my/** → stops found in the browser → server rebuilds each stop from the stop map (riders can't inject stop data) → published with its own update URL and catalog entry (`addedBy`). Limits: 20 routes/rider, 4,000 stops/route. Verified live 2026-12-09: real Strava sign-in → route added → on the Karoo list
- [ ] Strava deauthorization webhook (delete a rider's routes when they disconnect from Strava's side)

### Phase 4 — Shared edits and moderation
- [~] Edits attributed, in history, one-click revert; Turnstile + rate limits on public endpoints
  - [x] Attributed history for every change (moderator, rider, "confirmed by a second rider", revert), **Undo** per change; 100 suggestions/rider/day
  - [ ] Turnstile on public writes (needs a Turnstile site key) if abuse shows up
- [x] New contributors' edits to shared stops start as suggestions until a second rider (same fingerprint) or a moderator confirms; trusted riders apply directly; moderator queue with approve / trust / reject / block (**Fix a stop** on /my/, **Suggestions** on /admin)
- [x] Auto-publish routes whose stops changed: hourly cron Worker (`server/cron/`) → `/internal/autopublish`, after 30 quiet minutes; per-route switch on /admin
- [ ] Confidence by source and agreement (phone call > several riders > one rider > OSM), time-decaying
- [ ] Rider open/closed reports from the Karoo (see §4) feed the same store
- [ ] Optionally contribute verified hours back to OpenStreetMap

---

## 5c. Direction change: match any Karoo route on the device (decided 2026-12-10)

Riders shouldn't have to pick a route Pie Town knows about. Pie Town works on whatever route the
rider is navigating on the Karoo (synced from Strava, RideWithGPS, Komoot, Garmin, a GPX…). The
route never leaves the Karoo, which also keeps Pie Town clear of Strava's API rules on sharing
and storing athletes' routes (Policy §2.3, §6.2), and makes Strava optional (sign-in only for
sending fixes; email sign-in planned).

What's shared is per stop, not per route: OSM stops + riders' fixes, cut into the same
quarter-degree map squares as the website's stop map. Measured sizes (gzip, name + hours):
whole Tour Divide corridor ≈ 90 KB; Colorado ≈ 380 KB; New Mexico ≈ 150 KB.

- [~] 1. Matching on the Karoo: decode `NavigatingRoute.routePolyline` (precision 5), find stops
  within the corridor, route mile + detour per pass, same rules as tools/prep (`:core`, tested
  against the TS output)
- [~] 2. Stop packs: per-square stop data with riders' fixes and opening times worked out
  (open/unknown spans for the coming weeks), plus a per-square change feed. Done: GET /fixes
  (riders' fixes by square, applied on the Karoo); the on-device hours parser now reads 96% of
  OSM opening_hours; update.bat precomputes spans for the other 4% (hours/<square>.json, 120 days)
- [~] 3. Extension: on a new navigated route, fetch the squares it passes (phone or Wi-Fi), match,
  feed ResupplySummary; re-match on reroute (debounced); cache squares on the device.
  First version uses the website's stop-map squares (no riders' fixes, simple hours parser);
  update.bat writes squares.txt (squares with stops) and splits squares over 80 KB into pieces
- [~] 3b. Map layer: pins for the next 20 stops (open state and ETA in the label) and a gold line
  from the route to each stop more than 100 m off it; navigation stays on the route
- [~] 4. Regions screen: download whole states before a trip; refresh when online. Built:
  regions.json at deploy (state bounding boxes), Regions screen on the Karoo, offline fixes
  fall back to any saved fixes for the squares
- [x] 5. Website: "Choose a route" becomes optional (shared well-known routes); email sign-in.
  Done: `/my/` reworked around fixing stops first (with local browser-only GPX stop lookup via
  `/tiles/v2/` + `/fixes` + `/papi/stops/lookup`), shared route publishing tucked into an optional
  drawer, home page updated with Karoo GitHub Releases download link + sideload instructions, and
  privacy-preserving passwordless email magic-link sign-in via Resend (`/auth/email/start` +
  `/auth/email/callback`, `0011_email_auth.sql`, zero raw emails stored in D1). Stop-map tiles
  also moved to Cloudflare R2 (`pie-town-tiles`, `v2/` prefix, served via `/tiles/v2/[[path]].ts`
  with `ASSETS` fallback) with an incremental uploader (`server/scripts/upload-tiles.mjs` /
  `tiles-upload.bat`) and expanded region coverage for all 50 US states + DC and 13 Canadian
  provinces/territories (`regions.mjs` + `osm-extract.ts` presets).
- [-] Private Strava routes + Karoo linking: parked (superseded by on-device matching)

## 5d. Later: other devices (parked 2026-12-10)

Not started; after §5c is finished and field-tested.

- **Phone app, iOS + Android from one codebase:** React Native with Expo (TypeScript). Reuses
  tools/prep's matcher and stop building and the full `opening_hours` library (no "?" for the
  4% the Karoo can't read). Loads a GPX, a Pie Town route, or one shared from Strava/RWGPS;
  downloads squares + /fixes; works offline; phone GPS for position. Costs: Expo free plan (15
  iOS + 15 Android cloud builds a month; Android can also build locally), Apple Developer
  $99/yr, Google Play $25 once. Alternative: Kotlin Multiplatform reusing `karoo/core` (needs
  java.time / Normalizer replaced; iOS wants a Mac).
- **Garmin Connect IQ data field:** possible, but data fields can't read the loaded course, so
  riders would pick their route on the Pie Town site and the field downloads its stops (like
  the original route-file flow). Monkey C rewrite, tight memory.
- **COROS DURA, Wahoo ELEMNT:** no on-device third-party apps; not possible today.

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
- [x] Prep tool: CLI script first, or web app from the start? → CLI first (see Decisions log); the web app came later (§5b)
- [x] How does extension receive route JSON in v0 (sideload file vs. URL download)? → URL download, over Wi-Fi or the phone; adb for development (see Decisions log)
- [x] Route matching: require using our GPX, or match any loaded route geometrically? → **Any route, matched geometrically on the device** (Decisions 2026-12-09)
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
| 2026-12-09 | Karoo project layout: `karoo/` is one Gradle project, `:core` (pure Kotlin, PR #17) + `:app` (extension `dev.pietown`, id `pietown`). Build setup and plugin versions copied from Effort Fields (AGP 8.13.2, Kotlin 2.0.0, karoo-ext 1.1.9 from GitHub Packages, Glance for the field). minSdk 26 for `java.time` | Known to build on the dev PC; one project to open in Android Studio |
| 2026-12-09 | Route file parsing lives in `:core` with a small built-in JSON reader (no org.json / kotlinx.serialization), so it is tested on the JVM against real prep output. Tour Divide file (773 KB, 1,262 POIs): 255 ms parse on a PC, ~10 ms to evaluate every POI ahead | Testable without a device; no extra dependencies |
| 2026-12-09 | v0 on-device delivery for development: `adb push` to `/sdcard/Android/data/dev.pietown/files/route.json`; the extension reloads when the file's mtime changes. Position = `routeDistance − DISTANCE_TO_DESTINATION` while that stream has a value; off route the position is held and no pace samples are taken. Pace elevation = Karoo cumulative `ELEVATION_GAIN`. While no route is known, `OnNavigationState` is re-subscribed every 15 s (karoo-ext #81) | Simplest path to a field test; Wi-Fi download (PR #18) comes next |
| 2026-12-09 | First install on a Karoo 3 (k24): `:app` built in Android Studio with no code changes; route file pushed with adb and loaded (1,262 POIs, hours window Jun 11 – Jul 26). Android Studio must open `karoo/` (not `karoo/app`) and needs a Gradle JDK of 17–23 (Gradle 8.13 rejects JDK 25) | Recorded so the next setup is quick; on-route field test still to do |
| 2026-12-09 | Route updates: the route file carries `updateUrl` (prep `--update-base`); the extension checks that `latest.json` at start, every 30 min and on demand, whenever connected. Manifest and route files ≤ 90 kB via karoo-ext `MakeHttpRequest` (Wi-Fi or phone); larger files via the app's own HTTP client (Wi-Fi). Download → `.tmp` → verify bytes / SHA-256 / parse / routeId+version → rename into `files/routes/`; keep 2 versions. Active file = routeId of the most recently written file, highest version | Answers the open "how does the rider pick the URL" question from PR #18 for v0/v1: push once, then self-updating. Small files can update mid-ride over the phone |
| 2026-12-09 | **Stops are shared data, matched to any route.** The server keeps stops by id and area (hours, notes, closed flag, rider reports); the Karoo places them on whatever route it is navigating using `routePolyline`, and pulls changes for the stops it holds. Per-route files stay for curated race lists and for v0 until on-device matching lands | Riders use their own routes; phone-call edits and rider reports should reach everyone passing a stop, not one route file. Answers §7 "route matching" |
| 2026-12-09 | Hosting live: Cloudflare Pages project `pie-town-routes` (https://pie-town-routes.pages.dev), deployed with `npx wrangler pages deploy <site> --project-name pie-town-routes` (production branch `main`). End-to-end update tested on a Karoo 3: fc-steamboat v2 → v3 published, found, downloaded, verified and switched to from the status screen. Headers as designed (`latest.json` no-cache; versioned files immutable) | v0/v1 delivery path works on real hardware |
| 2026-12-09 | Server v2 starts as Pages Functions + D1 on the same project as the route files (`pie-town-routes`): public `/<route>/latest.json` and versioned files are rebuilt from D1 on Publish (same URLs, Karoo unchanged); `/admin` + `/api` behind Cloudflare Access, and the API also verifies the Access JWT (unconfigured = locked). Hours entered in the admin must be clean opening_hours syntax (any opening_hours.js warning is an error; the prettified value is offered). Hours spans are computed zone-free (`expandOneZoned`) so Workers (UTC) match the prep tool exactly; sun-relative hours publish as unknown on the server | One deploy, no CORS, no change on the device; strictness because opening_hours.js silently misreads loose input ("7 till 7" → "7-7") |
| 2026-12-09 | Server live on `pie-town-routes.pages.dev` (D1 `pie-town`, Access team `fancy-feather-090b`, app "Pie Town admin": `/admin` + `/api`, Allow policy on the owner's email, Cloudflare login). First edit → Publish (v4) → Karoo downloaded it. Deploys need `--branch main` (`server/deploy.bat`); route loads via `server/seed.bat`. Prep now skips dispersed campsites (bare unnamed `tourism=camp_site`) | v2 admin loop works end to end on real hardware |
| 2026-12-09 | Change feed: the server records each published POI entry and the version it last changed in; `GET /<route>/changes?since=N` returns changed entries + removed ids + the latest header and POI count (410 before tracking began, 413 over 90 kB). The Karoo tries it before a big download, applies it to its file (count + parse checked) and saves the new version. Tour Divide test: 3 edits = 1.6 kB vs 518 kB; merged file identical to the full one | Mid-route updates over the phone link (karoo-ext `MakeHttpRequest`, ≤ 100 kB) without Wi-Fi |
| 2026-12-09 | Correction: the Karoo's Wi-Fi was off for every update test (fc-steamboat v2 → v5), so manifest checks and small route files (11–16 kB) already worked over the phone via the Hammerhead Companion app (karoo-ext `MakeHttpRequest` BT path). Large files (Tour Divide, 518 kB) use the app's own HTTP client and need Wi-Fi; off Wi-Fi only the change feed can update them | Phone path verified on hardware |
| 2026-12-09 | **Product direction: a public, crowdsourced route workspace.** The admin page grows into a site where anyone signs in (Strava first), adds a route, and edits shared stops; edits help every route through those stops. Phases: catalog → stops by map area + browser matching → public sign-in + add route → shared edits with history, suggestions and moderation (§5b). Pie Town credits OpenStreetMap and shared stop data stays under its open license (ODbL) | Riders plan their own routes; one rider's phone call or note should help everyone passing that stop |
| 2026-12-09 | **Route files over the phone come in ≤ 90 kB byte ranges** (`?offset=&length=` on versioned files), stitched and verified by size + SHA-256 on the Karoo. All Karoo HTTP goes through karoo-ext; the Wi-Fi-only app HTTP client path is gone. The catalog lives at `/catalog` on the same host as a route's `updateUrl` | karoo-ext caps bodies at ~100 kB, riders are usually on the phone link, and versioned files are immutable so ranges are safe |
| 2026-12-09 | **Stop map = static JSON tiles on Pages; matching runs in the browser** with the prep tool's code (esbuild bundle), not on the server. Routes are saved via `POST /api/routes` + chunked `/import` (json_each, one statement per table). New stops are inserted, existing ones untouched (shared edits win). Tiles are built on the PC and deployed, not committed | Workers Free has 10 ms CPU; static files cost nothing and cache well; one code path (build.ts) for CLI and web keeps results identical |
| 2026-12-09 | **Riders sign in with Strava; their imports can only add real stop-map stops.** The browser sends `{id, routeMile, detourM}` per map area; the server reads that tile (`env.ASSETS`), classifies the OSM tags with a copy of `classify.ts`, and fills in name/hours/tz/position itself. Tiles carry the time zone and are quarter-degree (largest ~700 kB, parses in ~3 ms under the 10 ms CPU limit). Riders' route ids get a random tail; owners publish their own routes | First-writer-wins shared stops would otherwise let anyone plant fake stops or hours for every route through a town |
| 2026-12-09 | **Riders' stop fixes are suggestions; two matching riders, a trusted rider or a moderator apply them.** All edits go through one validate/apply path (`src/stop-edit.ts`) so they're checked, attributed, in history and revertible. Riders can change hours/notes/closed only (not names); the verified date is "today" in the stop's time zone | Keeps crowd edits useful without letting one account rewrite shared stops; agreement handles the common case (two riders called the same store) without a moderator |
| 2026-12-09 | **Pie Town stores no rider names.** Riders are a random tag ("Rider 3F9A") plus an internal id; the Strava athlete id is stored only as an HMAC (key from the client secret) and inside the encrypted tokens. Migration 0007 scrubbed names and raw ids already stored. Moderation (trust, block, track record) works on the account, not the name | Dustin didn't want names kept; accountability only needs a stable, blockable identity |
| 2026-12-09 | **Auto-publish:** an hourly cron Worker (`pie-town-cron`) calls `POST /internal/autopublish` (shared `CRON_SECRET`) one step per request (prepare a batch or publish), up to 45 steps a run; a route is due after 30 quiet minutes (`routes.changed_at`, set by a trigger). Pages Functions have no cron, and one request per step keeps each under 10 ms CPU | Fixes reach Karoos within about an hour without anyone pressing Publish; a moderator's editing session still goes out as one version |
| 2026-12-10 | **Security review fixes:** Origin check on moderator writes (Access is cookie-based, so /api was CSRF-able); rider routes never auto-published before their first manual publish; per-rider daily budgets; agreement only between accounts 3+ days old and never for closing; static files excluded from Functions (`_routes.json`); counts stored at publish for /catalog; security headers on every page | An independent review found these; the CSRF one could have put fake stops on routes via a moderator's browser |
| 2026-12-10 | **Match any Karoo route on the device; share stops, not routes.** The Karoo reads the navigated route's polyline, fetches stop data for the map squares it passes, and matches locally. Route files and the route list become optional | Riders use routes from anywhere; no route leaves the device (Strava's API Policy limits sharing/storing athletes' routes); battery cost is one match per route load |
| 2026-12-10 | **First on-device stops come from the website's stop map.** The Karoo fetches `/tiles/v2/<square>.json`, keeps them a week, and builds stops with a Kotlin copy of the website's rules (tested to give the same stops). The Pie Town route file is only the fallback | Works now with no server changes; stop packs (riders' fixes, precomputed hours, small enough pieces) replace it later |
| 2026-12-10 | **Stops ahead field.** A second graphical field lists the next stops of every kind (a place serving several kinds is one row) with time until arrival, as many as fit | Riders plan beyond the next food and water ("another stop in 3 hours"); the Resupply field stays as it is |
| 2026-12-10 | **Detours shown on the map, not navigated.** Stops ahead go on the Karoo map as pins with a line from the route; Pie Town doesn't switch navigation to a stop | Extensions can't load or restart a route, so switching to a stop would lose the route; staying on it lets the Karoo guide the rider back as usual. A "Navigate to" option (LaunchPinDrop) can come later |
| 2026-12-10 | **Riders' fixes reach the Karoo as a small per-route feed, not rebuilt squares.** GET /fixes?cells=… returns stops people edited (or added) in those squares; the Karoo replaces the OSM versions, drops closed ones and adds the rest. Hours stay strings, read by the on-device parser (extended to 96% of OSM values) | Cheap on Workers Free (one indexed query, cached 5 min); no tile rebuild per fix; the last 4% of hours can get server spans later |
| 2026-12-10 | **Other devices parked (§5d).** Phone app (Expo, iOS + Android from one codebase) and a Garmin Connect IQ field come after on-device matching is finished and ridden; COROS and Wahoo allow no on-device apps | Bigger wins first; the phone app would reuse tools/prep's TypeScript |
| 2026-12-11 | **Race stops page, no rider tracking.** /race/ lists race routes; /race/?id=… shows every stop with hours, the longest gaps, and what a rider at a given mile, pace and time will find open (the dot watcher types the mile from the race tracker). No rider positions | Draws dot watchers to Pie Town without handling riders' locations; rider positions only with a tracking provider's permission (e.g. Trackleaders), never scraped |
| 2026-12-11 | **Race holds.** Moderators set a race (route + window); during it, riders' fixes to stops on that route are saved but not applied (trusted riders and agreement too) and moderators can only apply closures. When the window ends, the hourly cron applies fixes two riders agreed on; the rest wait for moderators | Self-supported rules (Tour Divide Rule 2): every racer gets the same stop data and nobody can have friends update stops ahead of them mid-race; closures stay possible for safety |
| 2026-12-10 | **Hours the Karoo can't read are precomputed at deploy, per square.** update.bat runs opening_hours.js over the ~4% of stops the device parser rejects (a JS copy of its grammar decides which) and writes 120 days of spans per square; the Karoo uses them first, else its own parser | No Worker CPU limits at deploy; files stay small (largest 63 KB); deploy at least every few months to keep them current. Riders' fixed hours still use the device parser |
| 2026-12-11 | Custom domain **pietown.bike** (Cloudflare DNS, Pages custom domain, apex + www) is the public address: `PUBLIC_BASE_URL`, the cron's `SITE_URL`, the Karoo app's catalog/tiles/fixes URLs, the phone app and the docs use it. `pie-town-routes.pages.dev` stays live, so Karoos on older builds and route files published before this keep working. Access covers `/admin` + `/api` on both domains; Strava's callback domain is `pietown.bike`. |
| 2026-12-11 | **Stop-map tiles move to R2 (`pie-town-tiles`, `v2/`) with incremental uploads + all 64 US/Canada regions.** Pages Functions serve `/tiles/v2/*` from R2 (with ETag/304, HEAD, CORS, and `ASSETS` fallback); `server/tiles-upload.bat` (`upload-tiles.mjs`) uploads only changed files by SHA-256 manifest, putting `index.json`/`squares.txt`/`regions.json` last so code deploys (`update.bat`) stay fast. `regions.mjs` covers all 50 US states + DC and 13 Canadian provinces/territories. | Scaling beyond Tour Divide states outgrows Pages' 20k static asset limit; separating tile uploads keeps deploys fast and safe |
| 2026-12-11 | **Privacy-preserving passwordless email sign-in (Resend).** `POST /auth/email/start` + `GET /auth/email/callback` send a 15-minute single-use magic link via Resend, discard the raw email address, and store only a keyed HMAC hash (`provider='email'`, `provider_id=h1:…`) plus a SHA-256 hashed login token deleted atomically on use (5/60m rate limit, same-origin CSRF check, local dev `devLink`). Contact addresses moved to `support@pietown.bike` / `privacy@pietown.bike`. | Lets riders fix stops without a Strava account while keeping Pie Town's zero-PII guarantee |

---
| 2026-12-12 | **Site nav lives in one place: `server/scripts/nav.mjs`.** It rewrites `<nav class="pt-nav">` in every page under `public/` (marking the current section); `update.bat`/`deploy.bat` run it before deploying and `test/nav.test.ts` fails if a page drifts. Pages stay static HTML. | Hand-copied navs had drifted (Devices missing on /race/, Races missing on /my/); a build-time sync avoids JS includes and Functions requests |
| 2026-12-12 | **Races page lists only routes a moderator marks as recognized events** (`routes.listed`, migration 0013, "On Races page" in /admin/). `/catalog` still returns every route (with `listed`) so Karoos can load personal routes; `/race/` shows listed ones sorted by start date. fc-steamboat (owner's own ride) is unlisted; Life Time Grand Prix races are the next to add. | Personal GPX rides were showing next to real events |

## 9. Related idea backlog (separate projects)

- **Voice encouragement on the Karoo** — family records messages, triggered by mile/location. Audio only via Bluetooth headphones paired to Karoo (built-in speaker = buzzer only); on-screen text fallback.
- **Pledge-on-completion challenges** — self-set goals verified via Strava, supporters pledge and are charged only on success.
- **Everesting / lap pacing field** — laps remaining, avg lap time, projected finish, lap decay.
- **Effort-based fueling prompts** — kJ + temperature-driven reminders.
- **Bail-out / "distance to help" field** — nearest road, town, known cell coverage.
- **Family-friendly dot-watching page** — plain-language rider status; pairs with voice messages.
- **Ultra sleep planner**, **supported-ultra crew coordination app**, **race report generator**.
