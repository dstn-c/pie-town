# Pie Town core (`karoo/core`)

Pure Kotlin/JVM logic for the Karoo extension: route model, ETA engine and open/closed
evaluation. No Android dependencies, no network: everything here works offline on the
device. Package `pietown.core`.

> **Status: written without a compiler.** The environment it was written in had no Kotlin
> compiler and no network for Gradle, so neither the code nor the tests have been compiled
> or run yet. Expect a few small fixes on the first build.

## What's here

| Path | What |
|------|------|
| `model/RoutePoi.kt` | `RoutePoi`, `RouteData`, `HoursSource`, `PoiCategory` — mirror of the route JSON (PLAN §6). `baseId` strips `#water` / `#p2` suffixes. |
| `hours/HoursEvaluator.kt` | Interface: `isOpen(hours, at)` / `nextChange(hours, at)`; `null` = unknown. |
| `hours/SimpleHoursEvaluator.kt` | **Stopgap** parser for common `opening_hours` forms (see below). |
| `eta/EtaEngine.kt` | Rolling moving pace, climbing-aware ETA, planned stops, detour (PLAN §4.2). |
| `eta/ElevationProfile.kt` | Elevation lookup and gain between two route distances. |
| `status/StatusEvaluator.kt` | Open / Tight / Closed / Unknown at ETA in the POI's zone (PLAN §4.3). |
| `status/Confidence.kt` | Confidence from `hoursSource` × age of `hoursVerifiedAt` (PLAN §5.5). |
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

## Stubbed / not yet done

- **Hours parsing**: `SimpleHoursEvaluator` handles only `24/7`, weekday ranges/lists,
  several time spans, `off`/`closed`, and ranges past midnight (`18:00-02:00`, `18:00-26:00`).
  Anything else (months, seasons, PH, sunrise, `+`, comments, …) returns `null` → Unknown.
  It will be replaced by an OSM `opening_hours` library behind the same `HoursEvaluator`
  interface once that choice is made.
- **JSON parsing** of the route file: not yet; the model is plain data classes.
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
