# Pie Town on the Karoo (`karoo/`)

Open **this folder** in Android Studio (File → Open → `karoo`), not `karoo/app` or the repo
root. If it warns about the Gradle JVM, pick a JDK 17–23 (Gradle 8.13 doesn't run on JDK 25).

| Module | What |
|--------|------|
| `core/` | Pure Kotlin, no Android, JVM tests: route matching (`match/`: polyline, corridor, stop building, riders' fixes), ETA, opening hours, open/closed, field text. See `core/README.md`. |
| `app/` | The Karoo extension (`dev.pietown`): data fields, the status and Stops ahead screens, the map layer, downloads. |

## One-time setup

`karoo-ext` comes from GitHub Packages, which needs a token even though it's public. Add to
`~/.gradle/gradle.properties` (your user folder, not this repo):

```
gpr.user=YOUR_GITHUB_USERNAME
gpr.key=ghp_token_with_read_packages
```

## Run it on the Karoo

1. Plug in the Karoo (USB debugging on), pick it in the device list, run **app**. After a
   change to the fields or the map layer, uninstall first so the Karoo re-reads them.
2. On a ride page, add the Pie Town fields (page editor → Pie Town):
   - **Resupply**: next food and water, and the next open one if the nearest won't be.
   - **Stops ahead**: the next stops of every kind with time until arrival, as many as fit.
     Tap it to open the Stops ahead screen.
3. Navigate **any route** on the Karoo, with the phone connected (Hammerhead Companion) or
   Wi-Fi. Pie Town reads the route's line, downloads the stop-map squares along it and the
   riders' fixes for them, and finds the stops. After that it works offline; squares are kept
   for a week.
4. Open **Pie Town** from the app list for the status screen: the navigated route, your
   position as the Karoo reports it, stop counts, squares not downloaded, riders' fixes. From
   there, **Regions** downloads whole states or provinces before a trip (keep the screen open
   until it's done), so routes loaded later work with no signal.

## What it shows

- **Resupply / Stops ahead fields:** state (OPEN, TIGHT = closes within 30 min of your ETA,
  CLOSED, ? = no or unreadable hours), distance including the detour, ETA in the stop's time
  zone. ETA uses your moving pace over the last 45 min plus climbing (default pace until
  10 min of moving data).
- **Off route or before the start:** distances include the Karoo's way back to the route; the
  Resupply field shows OFF ROUTE.
- **Map:** pins for the next 20 stops (Karoo icons, label with state and ETA) and a gold line
  to each stop more than 100 m off the route. Tap a pin → Navigate to.
- **Stops ahead screen:** tap a stop to open the Karoo's pin screen (Navigate to). Navigating
  to a stop replaces the route; select the route again afterwards.

## Fallback: a route file

A Pie Town route file (chosen on the status screen, or pushed with
`adb push route.json /sdcard/Android/data/dev.pietown/files/route.json`) is only used while
the Karoo hasn't sent a route line.

## Checking :core without Android Studio

`./gradlew :core:test`. (`core` is also compiled and tested with kotlinc 2.0.0 directly.)
