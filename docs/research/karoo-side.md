# Research: Karoo-side open questions

Researched 2026-12-08 for PLAN.md §4.1, §4.3, §3.4 and §7. Sources are linked inline. Where it says
"verified in source", the claim was checked by cloning the repo and reading the code at the
commit listed in [Sources](#sources-and-commits-inspected). "By code reading" means the
behaviour comes from the source and was not run.

## Summary and recommendations

1. **Opening hours: precompute in the prep tool and keep the parser off the Karoo.**
   The prep tool should use opening_hours.js (the reference implementation, with US/CA/MX
   public-holiday data and sunrise/sunset) to expand each POI's `hours` into a list of
   open intervals over a race window. It should store them as UTC epoch-minute pairs, alongside the raw
   string for display. On the Karoo, "open at T / next close / next open" then becomes a binary
   search with no time-zone database, no parser and no third-party library. Every JVM option
   checked has a significant gap (no PH handling, wrong `;` override semantics, seasonal+weekday rules
   that never match, or abandoned with heavy dependencies). See §1.
   - Trade-off: the file is bigger, and the hours are only valid inside the window. Outside the
     window the Karoo shows **Unknown**. If ride dates change, re-run the prep.
   - Prep-tool gotcha: opening_hours.js evaluates in the **JS process's local time zone**
     (it uses `Date#getHours/getDay` and has no UTC getters). Intervals must be computed with
     the process TZ set to the POI's `tz`, or with an equivalent shift.
2. **karoo-ext:** the latest tagged release is **1.1.9** (2026-03-17). `main` was bumped to **1.1.10** on
   2026-11-25, which adds a POI popup `description` and action button, but the release has no git tag yet.
   Get the route from `OnNavigationState.NavigatingRoute` (encoded polyline at precision 5, `routeDistance`, an
   elevation polyline of (distance, elevation) at precision 1, `name`, `reversed`, `rejoinPolyline`,
   `pois`, `climbs`). **It carries no route ID or file name**, so matching has to use `name`,
   `routeDistance` and geometry. For distance along the route, use
   `routeDistance - DISTANCE_TO_DESTINATION` while on route with no rejoin polyline. This is
   the RouteGraph pattern.
3. **Issue #81** is still **open** with no maintainer reply. Use the reporter's workaround:
   watch `DISTANCE_TO_DESTINATION`'s `FIELD_ON_ROUTE_ID`, and on a 0→1 transition (or whenever
   the state is Idle but the stream says the rider is on route) remove the `OnNavigationState`
   consumer and add it again.
4. **Getting route JSON onto the device (v0):** there is no user-facing way to copy files onto the
   device. Companion "sideloading" only handles APKs. Recommendation:
   (a) primary: the extension downloads the JSON from a URL **over Wi-Fi with a normal HTTP
   client** (OkHttp, `INTERNET` permission). There is no size cap, and RouteGraph already does
   this. Store it in `filesDir`.
   (b) dev fallback: `adb push` into the app's `getExternalFilesDir()`, which needs no storage
   permission.
   karoo-ext's `MakeHttpRequest` (over BT through the companion app) is capped at **100 KB** and meant
   for small in-ride calls. Use it for v1/v2 status deltas, not for full route files.
5. **Karoo 2 + Karoo 3:** karoo-ext targets both (`HardwareType.K2` / `KAROO`, and HH's FAQ says "the
   new Karoo and Karoo 2"). timklge's extensions use `minSdk 26` and state K2+K3 compatibility.
   Recommendation: support both, with `minSdk 26` so `java.time` is available. The caveat is that the
   only report of #81 is from a K2.
6. **UI:** data fields are `DataTypeImpl`. Numeric fields emit `StreamState`. Graphical fields
   (`graphical="true"`) push `RemoteViews` (Glance is fine) at **1 Hz max**, sized by
   `ViewConfig.gridSize` on a 60×60 grid. A field can fill a whole data page. There is no
   "full-screen extension page" API. The full list should be our own Activity, launched by
   tapping a graphical field (`actionStartActivity`, as RouteGraph does) or from a BonusAction. POIs can
   also go on the native map via `startMap` → `ShowSymbols`.
7. **timklge/karoo-routegraph** (Apache-2.0) is the closest prior art, and it **already evaluates OSM
   opening hours at an ETA** for nearby POIs. Its route, POI-snapping, distance-along-route,
   alert-service and Glance patterns are reusable with attribution. Do not reuse its opening-hours
   evaluator (see §1/§3).

### Proposed Decisions-log rows (2026-12-08)

| Date | Decision | Notes |
|------|----------|-------|
| 2026-12-08 | Prep tool normalizes `opening_hours` into UTC open intervals for a race window; the Karoo carries no OSM parser | opening_hours.js is the reference evaluator (PH for US/CA/MX, sun times). JVM evaluators are incomplete or abandoned. Raw string kept for display; outside the window → Unknown. Resolves §4.3 "evaluate hours at ETA" design |
| 2026-12-08 | v0 route JSON delivery: Wi-Fi download by URL inside the extension (OkHttp → `filesDir`), plus `adb push` to `getExternalFilesDir()` for dev | No user file sideload on Karoo. `MakeHttpRequest` is BT/companion with a 100 KB cap, so keep it for small v1/v2 deltas. Resolves §7 "sideload vs URL" |
| 2026-12-08 | Support Karoo 2 and Karoo 3 (karoo-ext 1.1.9, minSdk 26) | karoo-ext supports both. Test #81 workaround on K2. Resolves §7 "Karoo 2 support" |
| 2026-12-08 | Route matching by `NavigatingRoute.name` + `routeDistance` tolerance, confirmed by geometry (sampled polyline vs route JSON) | No route ID is exposed. Informs §7 "route matching" (likely: match any loaded route geometrically, with our GPX the easy path) |
| 2026-12-08 | Distance along route = `routeDistance − DISTANCE_TO_DESTINATION` when on route and `rejoinPolyline == null`; otherwise hold the last value | RouteGraph pattern. Handle `reversed` by reversing the polyline |
| 2026-12-08 | #81 workaround: re-subscribe `OnNavigationState` on ON_ROUTE 0→1 | Issue open, no maintainer response |

---

## 1. Evaluating OSM `opening_hours` on the Karoo

### Requirements recap
"Is it open at instant T in the POI's tz, and when does it next close or open?" This must work offline on
Android/Kotlin. The data is US/Canada/Mexico (Tour Divide), so seasonal (`May-Sep ...`) and
`PH off` rules matter.

### Options surveyed

| Option | License | Evaluates? | Seasonal (month/date ranges) | PH/SH | Maintenance | Deps / Android |
|---|---|---|---|---|---|---|
| [simonpoole/OpeningHoursParser](https://github.com/simonpoole/OpeningHoursParser) `ch.poole:OpeningHoursParser` 0.29.0 | MIT | **No**, parser and data model only | parses | parses | Active, low churn (last commit 2025-11-23); used by Vespucci | No runtime deps; Java 8 subset kept Android-safe per README |
| [leonardehrenfried/opening-hours-evaluator](https://github.com/leonardehrenfried/opening-hours-evaluator) `io.leonard:opening-hours-evaluator` 2.1.1 ([mvnrepository](https://mvnrepository.com/artifact/io.leonard/opening-hours-evaluator): 2025-09-12) | MIT | Yes: `isOpenAt`, `isOpenUntil`, `isOpenNext`, `wasOpenLast` | **Partial.** By code reading, a rule with both dates and weekdays (e.g. `May-Sep Mo-Fr 08:00-17:00`) matches neither branch (`weekdayMatches` requires `getDates()==null`, `dateMatches` requires `getDays()==null`; `OpeningHoursEvaluator.java` L174-178). Tests only cover date-only rules | **No.** `dateMatchesPublicHolidays` is a TODO (L255-256) | ~290 lines; last code fix 2025-09 | Depends on OpeningHoursParser. Compiled for Java 17 (needs AGP desugaring; uses `java.time`, so API 26+ or desugaring) |
| [goodudetheboy/OpeningHoursEvaluator](https://github.com/goodudetheboy/OpeningHoursEvaluator) (GSoC 2021, `dev.vespucci.gsoc.vh`) | MIT | Yes, plus next/last event | Yes (README claims the full spec, incl. easter, week numbers) | Yes, via WorldHolidayDates | **Abandoned:** last commit 2021-08-14, version 0.0.1 | Heavy: guava, commons-math3, commons-suncalc, **timeshape** (tz boundary data), WorldHolidayDates, OpeningHoursParser 0.25 |
| StreetComplete → [westnordost/osm-opening-hours](https://github.com/westnordost/osm-opening-hours) 0.4.0 | MIT | **No**, parse/serialize only (no evaluation code in the repo) | parses | parses | Active (2026-08-05); StreetComplete pins 0.4.0 | Pure Kotlin Multiplatform, no deps. A good base if we ever write our own evaluator |
| timklge/karoo-routegraph `OpeningHours.kt` (ANTLR grammar from [opening-hours/opening_hours_grammar](https://github.com/opening-hours/opening_hours_grammar)) | Apache-2.0 (app code, not a library) | Yes: `isOpen`, `getTimeUntilNextChange` | Month/year/week ranges evaluated | **No** ("holiday_sequence (PH/SH) – no holiday data available, skip") | Part of an active app | Needs antlr4-runtime + generated parser. By code reading: (1) uses device-default `Calendar`, not the POI tz. (2) `;` handled as "last *matching* rule wins", with time included in the match. The spec says a later rule overrides earlier ones for the whole **day**, so `Mo-Fr 08:00-18:00; We 10:00-12:00` would report open on We 09:00. (3) sunrise/sunset hardcoded (06:30/19:30). (4) next change only searched for 8 days |
| [opening_hours.js](https://github.com/opening-hours/opening_hours.js) 3.16.0 (prep tool only) | LGPL-3.0-only | Yes: `getState`, `getUnknown`, `getComment`, `getNextChange`, `getOpenIntervals(from,to)`, `getIterator` | Full | PH data for ~35 countries incl. **us.yaml with per-state lists**, ca.yaml, mx.yaml (verified in `src/holidays/`); SH from OpenHolidays; needs `{lat, lon, address:{country_code, state}}` | Very active (commit 2026-12-08) | JS: can't run on the Karoo, fine in the TS prep tool. **Uses local-time `Date` getters (no `getUTC*` in `src/index.js`)**, so evaluation happens in the process TZ |

### Precompute alternative

The prep tool already has opening_hours.js. For each POI, it calls
`oh.getOpenIntervals(windowStart, windowEnd)` with the process TZ = `poi.tz` (for example, group POIs by tz
and evaluate each group in a child process with `TZ=<tz>`, or set `process.env.TZ` before
constructing dates, but verify that Node picks up runtime TZ changes). It then emits a compact schema
such as:

```json
"hours": "Mo-Sa 07:00-20:00; Su 09:00-17:00; PH off",
"open": [[29148480, 29149260], [29149920, 29150700]],
"openUnknown": [],
"hoursWindow": [29145600, 29188800]
```

(epoch **minutes** UTC; `openUnknown` holds intervals where `getUnknown` is true, e.g. `"by appointment"`.)

On the Karoo: binary search on `open` gives open/closed, the next close (end of the containing
interval) and the next open (start of the next interval). "Tight" means `close - eta < X`. Time zones
are already resolved, and DST is handled by the JS engine at prep time. A Kotlin port is
around 30 lines and trivial to unit-test.

Size estimate: a Tour Divide-scale route has maybe 500–1,500 POIs. A 45-day window with 1–2 intervals
a day comes to about 1–2 KB of JSON per POI, so 0.5–3 MB uncompressed. It is very regular, so gzip
compresses it well. Fine for a Wi-Fi download and on-device storage. **Too big for `MakeHttpRequest`
(100 KB).** If size becomes a problem, switch to a per-date-range weekly template (`[{from,to,week:[[...],..7]}]` +
exception dates) for the same precision at much smaller size.

Trade-offs:
- **Pros:** one evaluator (the reference one) and no on-device parsing bugs. PH and sunrise work.
  Hand-edited hours in the prep UI flow through the same path. Karoo logic stays tiny and deterministic,
  with no tz database or holiday data on the device.
- **Cons:** the window must be chosen ahead of time (race start − 2 d → start + expected
  duration + slack). Re-prep if dates move. A bigger file. Mid-ride edits to `hours`
  (v1/v2 status updates) must also ship intervals. The server or prep side needs the same
  pipeline, which suits our architecture anyway.
- **Fallback if on-device evaluation is ever needed:** build a small evaluator on
  westnordost/osm-opening-hours (MIT, pure Kotlin, active parser). Do not adopt any of the
  JVM evaluators above as-is.

## 2. karoo-ext APIs for PLAN §4.1

Verified in source at hammerheadnav/karoo-ext `3cc9537` (2026-11-30). Repo:
https://github.com/hammerheadnav/karoo-ext. Docs: https://hammerheadnav.github.io/karoo-ext/.

**Version.** Tags run up to `1.1.9`. The [releases page](https://github.com/hammerheadnav/karoo-ext/releases)
says 1.1.9 (17 Mar) "adds tags to the manifest", KOS 1.634.2440+. `lib/build.gradle.kts` on `main` says
`libVersion = "1.1.10"` (commit "Bump to 1.1.10", 2026-11-25; adds POI `description` /
`actionLabel` / `actionIntent`, `OnAudioAlertSettings`, numeric preview, optional fit type on
fields). There is no 1.1.10 tag/release yet, and I could not check GitHub Packages. The dependency is
`io.hammerhead:karoo-ext` from GitHub Packages (needs a GitHub token even though it is public; see the README).
The Effort Fields setup can be reused.

**Loaded route: `OnNavigationState`** (`models/KarooEvent.kt`, since 1.1.3):
- `NavigationState.Idle`
- `NavigatingRoute(routePolyline: String /* Google encoded, precision 5 */, routeDistance: Double /* m */,
  routeElevationPolyline: String? /* (distance, elevation) pairs, Google-encoded precision 1, since 1.1.6 */,
  rejoinPolyline: String? /* path back to route; null when on route or breadcrumb */,
  rejoinDistance: Double? /* measured on a k24 (2026-12-10): the way back's length, not a route position;
    DISTANCE_TO_DESTINATION = way back + route left from the join point */,
  name: String, reversed: Boolean, breadcrumb: Boolean, pois: List<Symbol.POI>, climbs: List<Climb> /* 1.1.6 */)`
- `NavigatingToDestination(destination: Symbol.POI, polyline: String, elevationPolyline: String?, climbs)`.
  This happens if the rider uses "navigate to POI". The main route is then not in the state.
- `Symbol.POI.distancesAlongRoute: List<Double>` (1.1.6) gives Karoo's own snapping of route POIs.
- **There is no route ID or file name.** `name` + `routeDistance` + geometry are all we have for matching.

**Distance along route / to destination:** `DataType.Type.DISTANCE_TO_DESTINATION`
(`"TYPE_DISTANCE_TO_DESTINATION_ID"`), with fields `DISTANCE_TO_DESTINATION`, `NAVIGATION_STATE`,
`REROUTING_ENABLED` and `ON_ROUTE`. Also useful: `ELEVATION_REMAINING` (ascent remaining). There is no direct
"distance along route" type. RouteGraph computes it as `routeDistance - DISTANCE_TO_DESTINATION` (see §3).
Subscribe with `addConsumer(OnStreamState.StartStreaming(typeId))`.

**Issue #81** ([link](https://github.com/hammerheadnav/karoo-ext/issues/81)): "OnNavigationState not
emitted when navigation starts after subscription (Karoo 2, karoo-ext 1.1.9)". Opened 2026-09-03 by
AndyBasa. **Status: Open, no comments** (checked 2026-12-08). The state arrives on subscribe but not when the
route starts later, even though `ELEVATION_REMAINING` flips `FIELD_ON_ROUTE_ID` to 1. Later events do
arrive as climbs are passed. Workaround from the reporter: remove and re-add the consumer on the on-route
transition. That returns the full `NavigatingRoute`. No fix is visible in lib commits since 1.1.9.
A fix would probably land in KOS rather than the lib anyway. Recommended handling: re-subscribe on
ON_ROUTE 0→1, plus a cheap periodic re-subscribe while Idle during a ride.

**Karoo 2 vs 3:** `HardwareType { K2, KAROO, UNKNOWN }` via `KarooInfo`. The README says the lib "largely
abstracts" the hardware differences. HH's [Extensions FAQ](https://support.hammerhead.io/hc/en-us/articles/31150180125083-Hammerhead-Extensions)
says karoo-ext supports "the new Karoo and Karoo 2". Release notes list "K2" for 1.1.2–1.1.8, and 1.1.9's notes only say
"Karoo". The #81 reporter runs 1.1.9 on a K2 and RouteGraph (lib 1.1.9) claims K2+K3, so 1.1.9 does
work on K2. Lib `minSdk 23`; timklge's apps use `minSdk 26`.

**Files / storage:** Hammerhead's [Companion App Sideloading](https://support.hammerhead.io/hc/en-us/articles/31576497036827-Companion-App-Sideloading)
covers **APK files or APK URLs only**. A [community thread](https://support.hammerhead.io/hc/en-us/community/posts/33436658933275/comments/33504109854875)
about pushing routes by adb found only `FitFiles` and no documented user path. Options:
- App-private `filesDir` / `getExternalFilesDir()`. No permission is needed, and adb can push into
  `/sdcard/Android/data/<pkg>/files/` for development.
- Shared external storage needs `READ_EXTERNAL_STORAGE`. RouteGraph sets `targetSdk = 28` and requests it
  to read `/sdcard/offline/maps` (the Karoo map files). That is a legacy-storage approach we should avoid.
- Bundle a JSON asset in the APK. Fine for a field test, but a rebuild is needed per route.

**HTTP:** `OnHttpResponse` with params `MakeHttpRequest(method, url, headers, body, waitForConnection = true)`.
"Make an HTTP request via Karoo's best network connection. Wi-Fi if connected, otherwise, if supported, via BT to
a connected companion app". It should be "limited in size (<100K…)". `MAX_REQUEST_SIZE = 100_000` is
enforced on the request body. The response body is returned as `ByteArray`. Separately, an extension is a normal
Android app with `INTERNET` permission, so it can use OkHttp directly when the Karoo is on Wi-Fi. RouteGraph
downloads whole gzipped POI databases this way (`NearbyPOIPbfDownloadService.kt`).

**Data fields vs views** (`extension/DataTypeImpl.kt`, `models/ViewConfig.kt`, `internal/Emitter.kt`):
- Declare each field in `res/xml/extension_info.xml` as `<DataType typeId displayName description icon graphical previewValue/>`,
  and the extension as `class X : KarooExtension("id", "version")` with an intent-filter service.
- Numeric field: override `startStream(emitter: Emitter<StreamState>)` and emit `StreamState.Streaming(DataPoint(...))`.
- Graphical field: `graphical="true"`, override `startView(context, config: ViewConfig, emitter: ViewEmitter)`,
  and call `emitter.updateView(RemoteViews)`. **Throttled to 1 Hz** ("views emitted more frequently will be dropped").
  `ViewConfig.gridSize` is a fraction of a 60×60 grid (e.g. `(60,15)` = full width, quarter height), with
  `viewSize` in px, `textSize`, `alignment` and `preview`. A graphical field can also stream (`ShowCustomStreamState`,
  `UpdateGraphicConfig`). The sample app uses Glance to build the RemoteViews.
- No dedicated full-screen page API. Options are a graphical field sized 60×60 on its own data page, or our own
  Activity (RouteGraph launches `POIActivity` via Glance `actionStartActivity` from a field tap). There are also
  `BonusAction`s (1.1.7) for hardware-button-triggered actions.
- Map: `extension_info mapLayer="true"` + `KarooExtension.startMap(emitter: Emitter<MapEffect>)` →
  `ShowSymbols(List<Symbol.POI>)`, `ShowPolyline`, `HideSymbols`. In 1.1.10 a POI popup can show a `description`
  and a button that launches our intent, which is a nice way to show "Open until 20:00" on the native map.
- Alerts: `InRideAlert`, `PlayBeepPattern`, `SystemNotification` effects.
- Note that `startStream`/`startView` only run while a field is on screen. For background work (closing-soon
  alerts) run a consumer in the extension service itself, as RouteGraph's `PoiApproachAlertService` does.

## 3. timklge's open-source Karoo extensions

Repos checked (all **Apache-2.0**): [karoo-routegraph](https://github.com/timklge/karoo-routegraph)
(`631c922`, 2026-09-14), [karoo-headwind](https://github.com/timklge/karoo-headwind),
[karoo-powerbar](https://github.com/timklge/karoo-powerbar) and [karoo-reminder](https://github.com/timklge/karoo-reminder).
RouteGraph is the relevant one. It uses karoo-ext 1.1.9, minSdk 26, targetSdk 28, Glance 1.1.1 and turf (Mapbox Java).

RouteGraph features relevant to us (from its README): an elevation profile with POIs and climbs, a minimap,
"Distance to POI", "Elevation to POI", **"ETA at POI"** (power-based model in `TravelTimeEstimationService.kt`,
with a speed/gradient fallback without a power meter), a POI list Activity, nearby POI search through Overpass
**or offline POI databases downloaded per region**, POI approach alerts, and **opening-hours evaluation at the
ETA** in the nearby/search lists (`isOpen(eta, hours)`, `getTimeUntilNextChange`). It covers part of what Pie Town
does, but it is general-purpose and has no curated hours, confidence data or route-specific data pipeline.

Patterns worth reusing (with Apache-2.0 attribution and NOTICE):
- **Flow wrappers** (`KarooSystemServiceProvider.kt`): `callbackFlow { addConsumer…; awaitClose { removeConsumer } }`
  for events and `streamDataFlow(typeId)` for data types. These are clean and easy to copy.
- **Distance along route** (`RouteGraphUpdateManager.kt` ~L196-212): `routeDistance - DISTANCE_TO_DESTINATION`
  only when `NavigatingRoute` has `rejoinDistance == null && rejoinPolyline == null`. Otherwise it keeps
  `lastKnownPositionAlongRoute`. For `NavigatingToDestination` it uses the destination polyline length.
- **Reroutes / route changes:** decode the `routePolyline` (`LineString.fromPolyline(p, 5)`), reverse it if `reversed`,
  and compare it with the known route. On a change, reset the last known position and recompute POI distances.
  Off-route (rejoin) keeps the last on-route position, so ETA does not jump.
- **POI snapping** (`pois/PoiUtils.kt` `calculatePoiDistances`): walk the segments, find the nearest point per segment
  within `maxDistanceToRoute`, keep several candidates per POI (for out-and-backs, deduped within 3× the threshold),
  and produce `NearestPoint(pointOnRoute, distanceFromPointOnRoute, distanceFromRouteStart)`. This is the same as our
  prep-time `routeMile`/`detourM`, and it is useful on device if we match against a Karoo-loaded route.
- **Background alerts** (`PoiApproachAlertService.kt`) and **throttled Glance views** for graphical fields.
- Settings stored as JSON in DataStore, and OkHttp Wi-Fi downloads to `filesDir`.

Not to reuse: `OpeningHours.kt` (see §1: no PH, device tz, `;` semantics) and the `targetSdk 28` + storage-permission approach.
RouteGraph does **not** implement the #81 re-subscribe workaround (it just `combine`s `stream<OnNavigationState>()`
with the ON_ROUTE stream).

## Verified vs. not confirmed

Verified (source read at the listed commit, or primary page fetched):
- All karoo-ext models/APIs above, the 1.1.9 tag, and 1.1.10 on main.
- #81 is open with no comments.
- MakeHttpRequest's 100 KB limit.
- RouteGraph patterns and its opening-hours limitations (by code reading).
- leonard evaluator's PH TODO and the date+weekday branch logic (by code reading, not run).
- westnordost and OpeningHoursParser are parse-only.
- opening_hours.js license, API, US/CA/MX holiday files, and local-time getters.
- Companion sideloading is APK-only.

Not confirmed:
- Whether karoo-ext 1.1.10 is published to GitHub Packages (there is no tag/release; the packages API was not reachable here).
- The Android/API level of Karoo 2 and Karoo 3. Public sources found don't state it. Inferred ≥26 from timklge's
  minSdk for K2+K3 builds.
- Whether `adb push` into `Android/data/<pkg>/files` works on the K3's Android version (standard on Android ≤10.
  On 11+ the adb shell normally still can, but this was not tested on a device).
- Whether #81 also affects the Karoo 3. It was only reported on K2.
- Leonard evaluator behaviour was not executed, because Maven Central and npm were blocked from this sandbox.
- opening_hours.js runtime TZ handling in Node was not executed.
- The size estimate for the precomputed intervals is arithmetic, not measured.

## Sources and commits inspected

- hammerheadnav/karoo-ext `3cc9537` (2026-11-30): https://github.com/hammerheadnav/karoo-ext. Releases: https://github.com/hammerheadnav/karoo-ext/releases. Issue #81: https://github.com/hammerheadnav/karoo-ext/issues/81
- hammerheadnav/karoo-ext-template: https://github.com/hammerheadnav/karoo-ext-template
- Hammerhead FAQ, Extensions: https://support.hammerhead.io/hc/en-us/articles/31150180125083-Hammerhead-Extensions
- Hammerhead, Companion App Sideloading: https://support.hammerhead.io/hc/en-us/articles/31576497036827-Companion-App-Sideloading
- HH community, route transfer via adb: https://support.hammerhead.io/hc/en-us/community/posts/33436658933275/comments/33504109854875
- timklge/karoo-routegraph `631c922`: https://github.com/timklge/karoo-routegraph (also karoo-headwind, karoo-powerbar, karoo-reminder)
- simonpoole/OpeningHoursParser `a9cc7ec`: https://github.com/simonpoole/OpeningHoursParser. Maven: https://central.sonatype.com/artifact/ch.poole/OpeningHoursParser
- leonardehrenfried/opening-hours-evaluator `17b09a5`: https://github.com/leonardehrenfried/opening-hours-evaluator. Versions: https://mvnrepository.com/artifact/io.leonard/opening-hours-evaluator
- goodudetheboy/OpeningHoursEvaluator `03faf98`: https://github.com/goodudetheboy/OpeningHoursEvaluator
- westnordost/osm-opening-hours `d0299f1`: https://github.com/westnordost/osm-opening-hours. StreetComplete `d4ddc1a`: https://github.com/streetcomplete/StreetComplete
- opening-hours/opening_hours.js `f29809f` (v3.16.0): https://github.com/opening-hours/opening_hours.js
- opening-hours/opening_hours_grammar (used by RouteGraph): https://github.com/opening-hours/opening_hours_grammar
