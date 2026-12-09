# Pie Town on the Karoo (`karoo/`)

Open **this folder** in Android Studio (File → Open → `karoo`), not `karoo/app`. If it
warns about the Gradle JVM, pick a JDK 17–23 (Gradle 8.13 doesn't run on JDK 25).

| Module | What |
|--------|------|
| `core/` | Pure Kotlin logic: route file parsing, ETA, open/closed, field text. No Android. See `core/README.md`. |
| `app/` | The Karoo extension (`dev.pietown`): the **Resupply** data field and a status screen. |

## One-time setup

Same as Effort Fields: `karoo-ext` comes from GitHub Packages, which needs a token even
though it's public. If Effort Fields builds on this machine, you already have it. Otherwise
add to `~/.gradle/gradle.properties` (your user folder, not this repo):

```
gpr.user=YOUR_GITHUB_USERNAME
gpr.key=ghp_token_with_read_packages
```

## Run it on the Karoo

1. Plug in the Karoo (USB debugging on), pick it in the device list, run **app**.
2. Push a route file built by the prep tool (`tools/prep`). The folder exists once the app
   has been installed:

   ```
   adb push tour-divide-2027.json /sdcard/Android/data/dev.pietown/files/route.json
   ```

   On Windows, adb is usually not on PATH; in PowerShell:
   `& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" push …`

   Or use Android Studio's Device Explorer and drop it into that folder as `route.json`.
3. Open **Pie Town** from the Karoo's app list and tap **Reload**: it shows the route, POI
   counts and the hours window.
4. Add the **Resupply** field (Pie Town) to a ride page: full width, a third of the page or
   more shows the "next open" line and pace; smaller shows one line per category.
5. Navigate **the same route** the file was built from (e.g. the RideWithGPS Tour Divide
   route). Position = route length − distance to destination, so a different route gives
   wrong miles.

After the push, everything is offline.

## What the field shows

Per category (food, water): the nearest stop ahead with a colored state (OPEN, TIGHT =
closes within 30 min of your ETA, CLOSED, ? = no hours) and, if that one won't be open, the
next stop that will be (→ line). Distances include the detour. ETA uses your moving pace
over the last 45 min with climbing from the route profile (default 4 m/s until 10 min of
moving data). Times are in the stop's own time zone, with the weekday if it isn't today.

## Not yet

Wi-Fi download of the route file, alerts, the full-screen list, matching the loaded route to
the file automatically, and anything online (v1/v2).

## Checking :core without Android Studio

`./gradlew :core:test`. (`core` was also compiled and tested with kotlinc 2.0.0 directly.)
