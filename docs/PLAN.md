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
- [ ] Karoo extension reads JSON, computes ETA + open/closed per POI
- [ ] Data field: next open food / next open water
- [ ] Full-screen "resupply ahead" view (list)
- [ ] Field test on a personal long ride

### v1 — Static hosted data file (still no server code)
Goal: "live-ish" updates via a curated file.

- [ ] Host route JSON on Cloudflare Pages / R2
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
- [~] Query Overpass API for POIs within configurable corridor (default ~1 km) — code and tests done; needs a first live run
  - [x] Food: convenience, supermarket, restaurant, cafe, fast_food, fuel (with shop)
  - [x] Water: drinking_water, springs (flagged), campground water
  - [x] Lodging (optional): motel, hotel, campsite
  - [x] Bike shops
- [x] Snap each POI to route → route mile + off-route detour distance
- [x] Dedupe / merge nearby duplicates

### 3.3 Hours
- [~] Parse OSM `opening_hours` (use an open-source parser) — validation via `opening_hours.js` wired in; not yet run against the real library
- [x] Flag POIs with missing hours
- [~] Manual editing UI for hours (incl. seasonal hours for race dates) — v0: edit the checklist CSV and pass it back with `--overrides` (OSM syntax covers seasonal hours); a real UI later
- [x] Notes field (cash only, closed Mondays, permanently closed, etc.)
- [x] Source + verified date per POI (`osm`, `phone_call`, `rider_report`, `community_sheet`)
- [x] Import from community resupply spreadsheets (CSV)
- [x] Phone-verification checklist export (list of POIs to call pre-race)

### 3.4 Export
- [x] Route data JSON (schema below)
- [x] Versioning (route id + version + generated_at)
- [ ] Load onto Karoo (sideload / download via extension)

---

## 4. Karoo extension

### 4.1 Platform / SDK
- [ ] Project setup on karoo-ext (reuse Effort Fields setup)
- [ ] Subscribe to `OnNavigationState` → loaded route + elevation polyline
  - [ ] Handle known quirk: state delivered on subscribe, not pushed when nav starts later (karoo-ext issue #81)
- [ ] Get distance-along-route / distance-to-destination
- [ ] Match loaded Karoo route ↔ downloaded route data (by id or geometry)
- [ ] Study timklge's RouteGraph extension (open source) for POI/route handling patterns

### 4.2 ETA engine
- [ ] Rolling moving pace (configurable window, e.g., last 30–60 min moving)
- [ ] Climbing-aware ETA (adjust for remaining elevation gain to POI)
- [ ] Optional planned stop/sleep time adjustment
- [ ] Time zone handling (routes cross zones — Divide does)

### 4.3 Open/closed logic
- [ ] Evaluate hours at ETA (date + weekday + seasonal)
- [ ] Margin states: **Open** / **Tight** (closes within X min of ETA) / **Closed** / **Unknown**
- [ ] Factor confidence/source into display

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
- [x] Prep tool: CLI script first, or web app from the start? → CLI first (see Decisions log)
- [ ] How does extension receive route JSON in v0 (sideload file vs. URL download)?
- [ ] Route matching: require using our GPX, or match any loaded route geometrically?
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

---

## 9. Related idea backlog (separate projects)

- **Voice encouragement on the Karoo** — family records messages, triggered by mile/location. Audio only via Bluetooth headphones paired to Karoo (built-in speaker = buzzer only); on-screen text fallback.
- **Pledge-on-completion challenges** — self-set goals verified via Strava, supporters pledge and are charged only on success.
- **Everesting / lap pacing field** — laps remaining, avg lap time, projected finish, lap decay.
- **Effort-based fueling prompts** — kJ + temperature-driven reminders.
- **Bail-out / "distance to help" field** — nearest road, town, known cell coverage.
- **Family-friendly dot-watching page** — plain-language rider status; pairs with voice messages.
- **Ultra sleep planner**, **supported-ultra crew coordination app**, **race report generator**.
