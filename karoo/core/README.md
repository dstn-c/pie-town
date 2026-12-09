# Pie Town core (`karoo/core`)

Pure Kotlin/JVM logic for the Karoo extension: route model, ETA engine and open/closed
evaluation. No Android dependencies, no network: everything here works offline on the
device. Package `pietown.core`.

> **Status:** compiles with Kotlin 2.0.0 and all tests pass (checked with `kotlinc` directly;
> Gradle couldn't run in that environment). Built as the `:core` module of `karoo/`.

## What's here

| Path | What |
|------|------|
| `model/RoutePoi.kt` | `RoutePoi`, `RouteData`, `HoursSource`, `PoiCategory` — mirror of the route JSON (PLAN §6). `baseId` strips `#water` / `#p2` suffixes. |
| `hours/HoursEvaluator.kt` | Interface: `isOpen(hours, at)` / `nextChange(hours, at)`; `null` = unknown. |
| `hours/IntervalHoursEvaluator.kt` | `HoursIntervals` + `IntervalHoursEvaluator`: precomputed UTC open/unknown intervals (epoch minutes) for a race date window, binary-searched. Proposed on-device format (research PR #16, not yet approved). |
| `hours/SimpleHoursEvaluator.kt` | **Stopgap / fallback** parser for common `opening_hours` forms (see below). |
| `eta/EtaEngine.kt` | Rolling moving pace, climbing-aware ETA, planned stops, detour (PLAN §4.2). |
| `eta/ElevationProfile.kt` | Elevation lookup and gain between two route distances; `fromPairs()` for karoo-ext `routeElevationPolyline` (distance, elevation) pairs. |
| `eta/RouteDistanceTracker.kt` | Distance along route = `routeDistance − DISTANCE_TO_DESTINATION` when on route with no rejoin polyline, otherwise holds the last value. |
| `status/StatusEvaluator.kt` | Open / Tight / Closed / Unknown at ETA in the POI's zone (PLAN §4.3). |
| `status/Confidence.kt` | Confidence from `hoursSource` × age of `hoursVerifiedAt` (PLAN §5.5). |
| `io/Json.kt`, `io/RouteFile.kt` | Dependency-free JSON reader and route file parser: POIs plus `HoursIntervals` per POI id from `hoursWindow` / `open` / `openUnknown`. |
| `status/ResupplySummary.kt` | Wording for the Resupply field: distance, ETA in the POI's zone, state label, "till 20:00" / "opens Tue 07:00". |
| `status/ResupplyPlanner.kt` | Upcoming POIs with status; `nextOpen(category)` and the "if closed → next" fallback. |

### ETA model (short version)

- Pace = last 45 min (configurable) of **moving** samples only; stops, data gaps > 2 min
  and backwards jumps are skipped.
- Moving time is split into flat time + climbing time (gain ÷ 600 m/h, configurable).
  The learned *flat* speed is used for remaining distance, and remaining climbing from the
  route's elevation profile is added on top, so climbing is not counted twice.
- Less than 10 min of moving data → default flat speed (4 m/s ≈ 9 mph), flagged
  `PaceSource.DEFAULT`.
- Planned stops (sleep, long resupply) strictly between rider and POI add their duration.
- The ETA is an `Instant`; it is converted to the POI's own `tz` only when hours are
  evaluated, so routes crossing zones (Denver ↔ Phoenix, Boise ↔ Pacific Idaho) work.

### Open/closed

- **Tight** = open at ETA but closing within 30 min (configurable, inclusive).
- Unknown/unparseable hours → **Unknown** with confidence `NONE`; Unknown never counts as open.
- Confidence: phone_call 1.0 > tracker/device 0.85 > community_sheet 0.75 > rider_report 0.6
  > osm 0.45 > none 0, times an age factor (≤30 d 1.0, ≤90 d 0.85, ≤1 y 0.65, older 0.4,
  undated 0.6), judged as of the ETA date.

### Hours on the device

The proposal (PR #16, docs/research/karoo-side.md) is that the prep tool expands
`opening_hours` into UTC open intervals plus "unknown" intervals for the race date window,
so the Karoo needs no OSM parser. `IntervalHoursEvaluator` implements that behind the same
`HoursEvaluator` interface. Its `hours` argument is an opaque key (e.g. the POI id), so it does
not depend on the JSON field name, which is still undecided:

```kotlin
StatusEvaluator(IntervalHoursEvaluator(intervalsByPoiId), hoursKey = { it.id })
```

Outside the window, inside an unknown span, or for a missing key the result is Unknown.
`nextChange` also returns null when an unknown span starts before the next flip.

## Stubbed / not yet done

- **Hours parsing**: `SimpleHoursEvaluator` (stopgap/fallback) handles only `24/7`, weekday ranges/lists,
  several time spans, `off`/`closed`, and ranges past midnight (`18:00-02:00`, `18:00-26:00`).
  Anything else (months, seasons, PH, sunrise, `+`, comments, …) returns `null` → Unknown.
  On the device the plan is `IntervalHoursEvaluator`; the OSM parsing moves to the prep tool.
- **JSON parsing** of the route file: not yet; the model is plain data classes, and the
  interval fields are not in `RoutePoi` until the schema extension is decided.
- `lastStatus` (v2 backend) is not in the model yet.
- No fatigue / night / surface modelling in the ETA.

## Running the tests

Needs JDK 17+ (Android Studio's bundled JBR works).

```sh
cd karoo/core
./gradlew test          # Windows: gradlew.bat test
```

Or open `karoo/core` in Android Studio / IntelliJ as a Gradle project and run the tests
under `src/test/kotlin`.

The Gradle wrapper (8.14.3) was generated from a local Gradle install. Plugin and library
versions (Kotlin 2.2.20, JUnit BOM 5.11.4) were chosen **without checking a registry**;
bump them if they do not resolve.

## Using it from the Android extension

Later, from the extension's `settings.gradle.kts`:

```kotlin
includeBuild("../core") // path to karoo/core; then implementation("pietown:pietown-core")
```
