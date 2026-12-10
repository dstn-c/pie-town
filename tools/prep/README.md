# Pie Town prep tool

GPX → OSM resupply POIs along the route (from a local OSM extract, or
Overpass) → route data JSON (`docs/PLAN.md` §6) for the Karoo extension.

Requires Node 22.6 or newer. TypeScript runs directly through Node's type
stripping, so there is no build step.

```sh
cd tools/prep
npm install
npm test
npm run extract -- --preset tour-divide      # once a week at most; see below
npm run prep -- --gpx ~/routes/tour-divide.gpx --route-id tour-divide-2027 \
  --osm .cache/osm/*.geojsonseq
```

Output goes to `out/<route-id>.json`. The command also prints a report with
counts per category, POIs missing hours (food, lodging and bike shops, in route
order: your phone-call list) and any `opening_hours` values that don't parse.

| Option | Default | |
|---|---|---|
| `--corridor <m>` | `1000` | Max distance from the route |
| `--out <file>` | `out/<route-id>.json` | |
| `--version <n>` | previous output's version + 1 | |
| `--osm <file>` | | POIs from `npm run extract` (`.geojsonseq`); repeatable. Without it, POIs come from Overpass |
| `--overpass-url <url>` | overpass-api.de | Use a mirror if the main instance is busy |
| `--cache-dir <dir>` | `.cache/overpass` | Responses are cached by query; rerunning is free |
| `--offline` | | Cached responses only |
| `--community <file>` | | Community resupply sheet (CSV), or a GPX whose waypoints are resupply POIs; repeatable |
| `--overrides <file>` | | Your edits: a filled-in checklist CSV |
| `--checklist <file>` | `out/<route-id>.calls.csv` | Phone-call checklist to write |
| `--race-start <date>` | | First ride day, `YYYY-MM-DD`. Precomputes hours for the Karoo (below) |
| `--race-days <n>` | `45` | Length of the hours window |

## POI source: local OSM extract (recommended)

The public Overpass server is overloaded and bans heavy users, so the
recommended source is a local extract:

```sh
npm run extract -- --preset tour-divide            # AB, BC, MT, ID, WY, CO, NM
npm run extract -- --region us/montana             # any Geofabrik path under north-america/
npm run extract -- --pbf ~/osm/some-area.osm.pbf   # a file you already have
```

For each region this downloads `<region>-latest.osm.pbf` from
[Geofabrik](https://download.geofabrik.de/) into `.cache/geofabrik/` (checked
against Geofabrik's `.md5`, reused for `--max-age` days, default 7), keeps only
the tags the classifier uses (`src/tags.ts`) with `osmium tags-filter`, and
writes `.cache/osm/<region>.geojsonseq` with `osmium export`. The downloads
total a few hundred MB; the filtered files are a few MB. `prep --osm` keeps
only POIs within `--corridor` of the route, and merges POIs that appear in two
neighbouring extracts.

Needs [osmium-tool](https://osmcode.org/osmium-tool/) on `PATH`: `apt install
osmium-tool`, `brew install osmium-tool`, or on Windows `conda install -c
conda-forge osmium-tool` (or run it in WSL). Behind an HTTPS proxy, set
`NODE_USE_ENV_PROXY=1` so Node's `fetch` uses it.

Overpass is still available (omit `--osm`). An Overpass error reply — a ban,
quota or timeout, which Overpass sends as HTTP 200 — now fails the run instead
of being cached as "no POIs".

## Hours: phone calls, edits and community sheets

Every run writes a **phone-call checklist**, `out/<route-id>.calls.csv`. It
opens in Excel or Google Sheets and lists every food, lodging and bike POI in
route order, with town, phone, website, current hours and a status (`no
hours`, `hours unparseable`, `unverified (osm)`, `verified 2026-05-01`).

The checklist is also the edit file. Fill in the last five columns, leave the
rest alone, and pass it back:

| Column | Meaning |
|---|---|
| `hours` | New hours in OSM syntax, e.g. `Mo-Sa 07:00-21:00; Su 09:00-17:00`, or seasonal: `Jun-Sep Mo-Su 07:00-21:00` |
| `hoursVerifiedAt` | `YYYY-MM-DD` |
| `hoursSource` | Default `phone_call` when hours or a date is given; or `rider_report`, `community_sheet`, `osm` |
| `notes` | Replaces the notes, e.g. `Cash only; closed Mondays` |
| `closed` | `yes` = permanently closed: removed from the route JSON |

```sh
npm run prep -- --gpx route.gpx --route-id tour-divide-2027 --overrides out/tour-divide-2027.calls.csv
```

Blank cells mean "no change". The new checklist carries all your edits forward
(including closed POIs, and edits for POIs that disappeared from OSM), so you
can keep editing the latest one. When `--overrides` and `--checklist` are the
same file, the old one is saved as `.bak` first. Edits apply to every pass of
an out-and-back. Hours that don't parse are reported and not applied.

**Community sheets** (`--community sheet.csv`): column names are matched
loosely (`Store`/`Name`, `Lat`/`Lon`, `Mile`, `Hours`, `Last Verified`,
`Notes`, `Type`, `Phone`, `Town`). A row updates an OSM POI of the same
category with a matching name within 2 km (or ±2 route miles); otherwise it
becomes a new `sheet:<name>` POI, if it is within 5 km of the route or has a
mile. Sheet hours that aren't OSM syntax ("7am-9pm daily") go into the notes
and are reported, so you can convert them in the checklist.

A row also matches an OSM POI of the same category whose name shares most
identifying words within 500 m ("Heavens Peak Organic Market" ~ "Heavens Peak
Organics Market"), any POI of the same category within 25 m ("Lodging
Options" on a motel), and, for water, any water POI within 150 m. When the
names differ, the sheet's name is kept as `Also listed as "…"` in the notes.

**GPX POIs** (`--community pois.gpx`): waypoints from a RideWithGPS export with
"POIs as waypoints", such as the 2026 Tour Divide file on bikepacking.com
(Sarah Swallow's POI set), are imported the same way, as `gpx:<name>` POIs.
`<type>`/`<cmt>` give the category (water; food, coffee, bar, store, gas →
food; shelter/lodging → lodging; bike_shop → bike). Campsites, summits,
danger, info, ATMs and unnamed or generic points are skipped and counted in
the report. A phone number in `<desc>` goes to the checklist; the rest of
`<desc>` (often free-text hours) goes into the notes as `GPX POI: …`.

Hours priority: `--overrides` > `--community` > OSM.

## How it works

1. **Route** (`gpx.ts`, `route.ts`): all track segments are joined in file order
   (route points are used if there's no track). Builds cumulative distance and
   climbing.
2. **Overpass** (`overpass.ts`): the route is simplified (100 m tolerance) and
   split into ≤ 50 km chunks. Each chunk is one `around` query with radius =
   corridor + tolerance, run one at a time, retrying with backoff on
   429/502/503/504.
3. **Classify** (`classify.ts`): food (restaurant, cafe, fast food,
   convenience, supermarket, general store, fuel only if it has a shop), water
   (drinking water, water points, springs flagged "treat", campgrounds with
   `drinking_water=yes`), lodging, bike shops.
4. **Dedupe** (`build.ts`): same category, within 50 m, same normalized name →
   one POI, preferring the one with `opening_hours`.
5. **Snap** (`route.ts`): nearest point on the full-resolution track gives
   `routeMile` and `detourM` (straight line). If the route passes a POI again
   more than 5 mi later (out-and-back), it gets a second entry, `…#p2`.
6. **Time zone and hours** (`deps.ts`): `@photostructure/tz-lookup` (offline)
   and `opening_hours` (validation).
7. **Hours spans** (`hours-expand.ts`, with `--race-start`): after community
   sheets and overrides, each POI's final `hours` is expanded with
   opening_hours.js into `open` and `openUnknown` spans: `[start, end)` pairs
   in UTC epoch minutes, covering the route's `hoursWindow` (00:00 UTC on the
   start date to 12:00 UTC the day after the last day). The Karoo only does a
   binary search on these, so holidays (`PH`), seasons and sunrise/sunset work
   without a parser on the device. Notes:
   - opening_hours.js uses the process time zone, so POIs are evaluated in
     groups with `TZ` set to each POI's `tz`.
   - Public holidays use the country from the POI's zone (US, Canada, Mexico),
     not the state, so state-only holidays are missed. A POI whose hours can't
     be evaluated gets `null` spans and shows as Unknown.
   - Without `--race-start` the spans are left out and the Karoo falls back to
     its simple parser.
   - Changing race dates means re-running the prep.

IDs are `osm:<type>/<id>`, with `#<category>` added when one OSM element is
several categories (`osm:way/7#water`).
