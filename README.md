# Pie Town

Know which resupply stops will be open when you get there.

Pie Town helps bikepackers and ultra riders on long, self-supported routes such as the Tour
Divide find the food, water, lodging and bike shops along their route, estimate when they will
reach each one at their current pace, and see whether it will be open when they arrive.

Website: https://pietown.bike

## Supported devices

| Device | Integration | What it does |
|--------|-------------|--------------|
| **Hammerhead Karoo (2 & 3)** | Native extension ([`karoo/`](karoo/)) | On-device route matching for any navigated route, **Resupply** and **Stops ahead** data fields, map pins with detour lines, and offline **Regions** downloads. |
| **Garmin Edge (530–1050)** | Connect IQ Data Field ([`garmin/`](garmin/)) | Live pace-based Food & Water `OPEN` / `TIGHT` / `CLOSED` status via automatic GPS-nearby stops (`/garmin/nearby`) or a named route ID (`/garmin/<routeId>`), plus enriched GPX export for *Up Ahead*. |
| **COROS DURA & Wahoo** (any GPS) | Enriched GPX export (`/gpx/<routeId>` & `/my/`) | Export any shared route or drop a local GPX on `/my/` (matched in-browser, never uploaded) to bake up to 180 resupply stops and compact hours (`5a-11p`) into `<wpt>` waypoints. |
| **Phone app (iOS & Android)** | Companion app — in development ([`mobile/`](mobile/)) | Offline route viewer, map with town labels, customizable corridor, and Bluetooth approach alerts that mirror resupply banners to COROS DURA, Wahoo, and smartwatches. |

## What you see on the Karoo

- **Resupply** data field: the next food and the next water ahead, with distance, ETA and a
  coloured state: **OPEN**, **TIGHT** (closes within 30 minutes of your ETA), **CLOSED** or
  **?** (no known hours). If the nearest one won't be open, it also shows the next one that will.
- **Stops ahead** data field: the next stops of every kind (food, water, lodging, bike), with
  time until you get there ("in 3h 20m") and whether each will be open. It shows as many as
  fit; tap it to open the Stops ahead screen.
- **Stops ahead** screen: one button per stop. Tapping a stop opens the Karoo's own pin screen,
  where you can choose **Navigate to**. (That replaces your route on the Karoo; select your
  route again afterwards.)
- **Map pins**: the next 20 stops appear on the Karoo map with their state and ETA in the
  label, plus a gold line from the route to each stop that is more than 100 m off it.
  Navigation stays on your route.
- **Pie Town** app (status screen): the navigated route, how many stops were found, the state
  of the downloaded map squares, and buttons for the Stops ahead screen and the older route
  list.

ETAs use your moving pace over the last 45 minutes plus the climbing left to each stop.
Times are shown in each stop's own time zone.

## How it works

- **Any route.** Pie Town works with whatever route you navigate on the Karoo (synced from
  Strava, RideWithGPS, Komoot, a GPX, ...). It reads the route's line from Karoo navigation.
- **Stop map from OpenStreetMap.** Shops, cafes, restaurants, fuel stations with shops,
  drinking water, springs, campgrounds, motels and bike shops are taken from OpenStreetMap
  extracts (Geofabrik), cut into quarter-degree map squares and published as small static
  files on the website (`/tiles/v2/`).
- **Matching on the device.** When a new route is navigated, the Karoo downloads the squares
  the route passes (over the phone through the Hammerhead Companion app, or Wi-Fi), finds the
  stops near the route and works out each stop's route mile and detour. The route itself is
  never uploaded.
- **Offline-first.** Downloaded squares are kept on the Karoo for a week. Once a route's stops
  are found, everything works with no connection. Load your route while you still have signal,
  or download whole states first on the Karoo's **Regions** screen (Pie Town app → Regions).
- **Riders' fixes.** Riders can sign in with email or Strava on the website (**/my/**) and suggest
  fixes to a stop: hours, a note, or "closed". A fix goes live when a second rider sends the
  same fix, the rider is trusted, or a moderator approves it. Every change is attributed to a
  random rider tag, kept in history and can be undone. The Karoo fetches the fixes for its
  route's squares (`/fixes`) along with the stop map and keeps them for offline use: edited
  stops replace the OpenStreetMap version, closed stops drop out, and stops added on the
  website appear.
- **Opening hours.** The Karoo reads OpenStreetMap `opening_hours` itself. It understands about
  96% of the values in the stop map; the rest (seasons, sunrise, free-text comments) show as "?".

## Repository layout

| Path | What |
|------|------|
| `karoo/` | Android/Gradle project for the Karoo. `core/` is pure Kotlin (route matching, ETA, open/closed logic, file parsing) with JVM tests; `app/` is the extension (`dev.pietown`): data fields, screens, map layer. |
| `garmin/` | Connect IQ Monkey C Data Field for Garmin Edge 530–1050 (`auto` GPS-nearby and named route modes, `build.bat`, sideload instructions in [`garmin/README.md`](garmin/README.md)). |
| `mobile/` | Expo / React Native companion app for iOS & Android (in development): offline route viewer, map, town labels, customizable corridor, and Bluetooth approaching-stop alerts for COROS/Wahoo mirroring. |
| `server/` | Cloudflare Pages site with Pages Functions and a D1 database: home page, rider pages (`/my/`, email & Strava sign-in, local GPX export), moderator admin (`/admin/`, behind Cloudflare Access), route/Garmin/GPX feeds (`/garmin/*`, `/gpx/*`), change feeds, and the stop map. `server/cron/` is the hourly auto-publish Worker. |
| `tools/prep/` | TypeScript (Node 22) prep tool: OSM extracts, matching a GPX to stops, opening hours, route files, map squares. Its matcher is also bundled for the website. |
| `tools/hours-mcp/` | Standalone MCP server and CLI for website-based POI `opening_hours` enrichment with 1-in-N human phone-verification sampling. |
| `docs/` | `PLAN.md` (plan, task tracker and decisions log), research notes. |

## Build the Karoo app

1. In Android Studio choose **File → Open** and pick the `karoo` folder (not `karoo/app`).
   If it warns about the Gradle JVM, pick a JDK 17–23 (Gradle 8.13 doesn't run on JDK 25).
2. `karoo-ext` comes from GitHub Packages, which needs a token even though the package is
   public (see `karoo/settings.gradle.kts`). Put these in `~/.gradle/gradle.properties` in
   your user folder, never in this repo:

   ```
   gpr.user=YOUR_GITHUB_USERNAME
   gpr.key=<a GitHub token with read:packages>
   ```

   The environment variables `GPR_USER` / `GPR_KEY` work too.
3. Plug in the Karoo with USB debugging on, pick it in the device list and run **app**.
4. On the Karoo, add the **Resupply** and/or **Stops ahead** fields (under Pie Town) to a ride
   page, then navigate a route.

Core tests without Android Studio: `cd karoo && ./gradlew :core:test`. More detail in
[`karoo/README.md`](karoo/README.md) and [`karoo/core/README.md`](karoo/core/README.md).

## Run and deploy the server

See [`server/README.md`](server/README.md) for first deploy, Cloudflare Access, Strava sign-in,
moderation and local development. On Windows the usual tasks are double-click scripts in
`server/`:

| Script | What |
|--------|------|
| `update.bat` | Apply new D1 migrations and deploy the site (to `main`) |
| `deploy.bat` | Deploy only |
| `tiles.bat` | Build the stop map squares from the OSM extracts (then `update.bat`) |
| `seed.bat` | Load a prep-tool route file into the live database (keeps edits) |
| `push-route.bat` | Download a route's latest published file and push it to a Karoo over USB (development) |
| `strava-secret.bat` | Store the Strava client secret as a Cloudflare secret |
| `cron-setup.bat` | Deploy the auto-publish Worker and set its shared secret |

Local development: `cd server && npm install && npm run dev` (see the README for `.dev.vars`).

## Privacy

- **Your route stays on your Karoo.** Matching happens on the device; the Karoo only downloads
  map squares and sends nothing about you or your rides.
- **No rider names.** Strava sends a name at sign-in; Pie Town drops it. Riders are a random
  tag ("Rider 3F9A"). The Strava athlete id is stored only as a keyed hash and inside
  encrypted sign-in tokens.
- No ads, analytics or tracking cookies. Riders can delete their account and routes at any time.
- Routes a rider chooses to add on the website (optional) are stored and, if published, listed
  publicly; see the privacy page for details.

Full details: https://pietown.bike/privacy/

## Data and attribution

Stop data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, available
under the Open Database License (ODbL), plus fixes from Pie Town riders. The shared stop data
stays under the ODbL. Route import on the website is powered by Strava.

## Screenshots

Screenshots go in [`docs/img/`](docs/img/) (how to take them: [`docs/img/README.md`](docs/img/README.md)).

<!-- Uncomment each line once the image is in docs/img/.
![Resupply field](docs/img/karoo-resupply.png)
![Stops ahead field](docs/img/karoo-stops-ahead.png)
![Stops on the Karoo map with detour lines](docs/img/karoo-map-pins.png)
![Pie Town status screen](docs/img/karoo-status.png)
![My routes on the website](docs/img/site-my.png)
-->

## Built with AI

Pie Town is a hobby project by a professional developer with 15 years' experience, built largely
with an AI assistant (Anthropic's Claude) under his direction and review. The code has automated
tests and the website has had a security review, but AI-written code can still have mistakes;
issues and fixes are welcome. See also the site's [About page](https://pietown.bike/about/).

## Status and roadmap

Pie Town is a hobby project in active development; it has run on a Karoo 3 but has not had a
full on-route field test yet. From [`docs/PLAN.md`](docs/PLAN.md) §5c (match any Karoo route
on the device):

- [~] Matching on the Karoo: decode the navigated route, find stops in the corridor, route
  mile and detour per pass (same rules as `tools/prep`, tested against its output)
- [~] Stop data: riders' fixes reach the Karoo (`/fixes`); still to do: server-computed
  hours for the ~4% the Karoo can't read
- [~] Extension: fetch the squares along a new route, match, re-match on reroute, cache on the
  device
- [~] Map layer: pins for the next 20 stops and gold detour lines
- [ ] Regions screen: download whole states before a trip; refresh when online
- [ ] Website: choosing a route becomes optional; email sign-in

Also planned: approach alerts, one-tap open/closed reports from the Karoo, confidence by
source and agreement, and a field test on a long ride. The full task list and decisions log
are in [`docs/PLAN.md`](docs/PLAN.md).
