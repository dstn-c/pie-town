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

- [ ] Prep script: GPX → OSM POIs along route → editable hours → JSON
- [~] Karoo extension reads JSON, computes ETA + open/closed per POI
- [~] Data field: next open food / next open water
- [ ] Full-screen "resupply ahead" view (list)
- [ ] Field test on a personal long ride

### v1 — Static hosted data file (still no server code)
Goal: "live-ish" updates via a curated file.

- [ ] Host route JSON on Cloudflare Pages / R2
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
- [ ] Upload / parse GPX (track + optional waypoints)
- [ ] Simplify & index route; compute cumulative distance & elevation
- [ ] Support known routes (e.g., Tour Divide) as shared presets

### 3.2 POI discovery
- [ ] Query Overpass API for POIs within configurable corridor (default ~1 km)
  - [ ] Food: convenience, supermarket, restaurant, cafe, fast_food, fuel (with shop)
  - [ ] Water: drinking_water, springs (flagged), campground water
  - [ ] Lodging (optional): motel, hotel, campsite
  - [ ] Bike shops
- [ ] Snap each POI to route → route mile + off-route detour distance
- [ ] Dedupe / merge nearby duplicates

### 3.3 Hours
- [ ] Parse OSM `opening_hours` (use an open-source parser)
- [ ] Flag POIs with missing hours
- [ ] Manual editing UI for hours (incl. seasonal hours for race dates)
- [ ] Notes field (cash only, closed Mondays, permanently closed, etc.)
- [ ] Source + verified date per POI (`osm`, `phone_call`, `rider_report`, `community_sheet`)
- [ ] Import from community resupply spreadsheets (CSV)
- [ ] Phone-verification checklist export (list of POIs to call pre-race)

### 3.4 Export
- [ ] Route data JSON (schema below)
- [ ] Versioning (route id + version + generated_at)
- [~] Load onto Karoo (sideload / download via extension)

---

## 4. Karoo extension

### 4.1 Platform / SDK
- [x] Project setup on karoo-ext (reuse Effort Fields setup)
- [~] Subscribe to `OnNavigationState` → loaded route + elevation polyline
  - [~] Handle known quirk: state delivered on subscribe, not pushed when nav starts later (karoo-ext issue #81)
- [ ] Get distance-along-route / distance-to-destination
- [ ] Match loaded Karoo route ↔ downloaded route data (by id or geometry) — **decided: geometry, any route** (see Decisions 2026-12-09)
  - [ ] Decode `NavigatingRoute.routePolyline` (precision 5) and place stops on it on the device (route mile + detour, out-and-back passes), same math as the prep tool's corridor step; port and share tests
  - [ ] Fetch stops for the route's corridor (bbox / tiles around the polyline) instead of a per-route file; cache by stop id, works offline after
  - [ ] Keep per-route files as an option for curated race lists (a list of stop ids on the shared data)
- [ ] Study timklge's RouteGraph extension (open source) for POI/route handling patterns

### 4.2 ETA engine
- [ ] Rolling moving pace (configurable window, e.g., last 30–60 min moving)
- [~] Climbing-aware ETA (adjust for remaining elevation gain to POI)
- [ ] Optional planned stop/sleep time adjustment
- [ ] Time zone handling (routes cross zones — Divide does)

### 4.3 Open/closed logic
- [~] Evaluate hours at ETA (date + weekday + seasonal)
- [~] Margin states: **Open** / **Tight** (closes within X min of ETA) / **Closed** / **Unknown**
- [ ] Factor confidence/source into display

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
- [ ] Auto-publish routes whose stops changed (now: owners/moderators press Publish), e.g. a daily cron Worker
- [ ] Confidence by source and agreement (phone call > several riders > one rider > OSM), time-decaying
- [ ] Rider open/closed reports from the Karoo (see §4) feed the same store
- [ ] Optionally contribute verified hours back to OpenStreetMap

---

## 6. Route data JSON (draft schema)

```json
{
  "routeId": "tour-divide-2027",
  "version": 3,
  "generatedAt": "2027-05-20T00:00:00Z",
  "timezoneStrategy": "per-poi",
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
      "lastStatus": null
    }
  ]
}
```

---

## 7. Open questions / decisions

- [ ] Project name
- [ ] Prep tool: CLI script first, or web app from the start?
- [ ] How does extension receive route JSON in v0 (sideload file vs. URL download)?
- [x] Route matching: require using our GPX, or match any loaded route geometrically? → **Any route, matched geometrically on the device** (Decisions 2026-12-09)
- [ ] Pace model: simple rolling average vs. something smarter (fatigue, night riding)
- [ ] Tour Divide rules check (self-support) — is using this tool OK?
- [ ] Monetization: free / donation / paid phone-verification for popular routes?
- [ ] Karoo 2 support, or Karoo 3 only?

## 8. Decisions log

| Date | Decision | Notes |
|------|----------|-------|
| 2026-12-08 | Offline-first, phased v0 → v1 → v2 | Start Karoo-only |
| 2026-12-08 | OSM/Overpass as base POI source | Google Places caching/ToS unsuitable for offline |
| 2026-12-08 | Cloudflare Workers + D1 for backend | Scale to zero; avoid Supabase free-tier pausing |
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

---

## 9. Related idea backlog (separate projects)

- **Voice encouragement on the Karoo** — family records messages, triggered by mile/location. Audio only via Bluetooth headphones paired to Karoo (built-in speaker = buzzer only); on-screen text fallback.
- **Pledge-on-completion challenges** — self-set goals verified via Strava, supporters pledge and are charged only on success.
- **Everesting / lap pacing field** — laps remaining, avg lap time, projected finish, lap decay.
- **Effort-based fueling prompts** — kJ + temperature-driven reminders.
- **Bail-out / "distance to help" field** — nearest road, town, known cell coverage.
- **Family-friendly dot-watching page** — plain-language rider status; pairs with voice messages.
- **Ultra sleep planner**, **supported-ultra crew coordination app**, **race report generator**.
