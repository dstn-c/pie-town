# Pie Town prep tool

GPX → OSM resupply POIs along the route (via Overpass) → route data JSON
(`docs/PLAN.md` §6) for the Karoo extension.

Requires Node 22.6 or newer. TypeScript runs directly through Node's type
stripping, so there is no build step.

```sh
cd tools/prep
npm install
npm test
npm run prep -- --gpx ~/routes/tour-divide.gpx --route-id tour-divide-2027
```

Output goes to `out/<route-id>.json`. The command also prints a report with
counts per category, POIs missing hours (food, lodging and bike shops, in route
order: your phone-call list) and any `opening_hours` values that don't parse.

| Option | Default | |
|---|---|---|
| `--corridor <m>` | `1000` | Max distance from the route |
| `--out <file>` | `out/<route-id>.json` | |
| `--version <n>` | previous output's version + 1 | |
| `--overpass-url <url>` | overpass-api.de | Use a mirror if the main instance is busy |
| `--cache-dir <dir>` | `.cache/overpass` | Responses are cached by query; rerunning is free |
| `--offline` | | Cached responses only |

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
   and `opening_hours` (validation only).

IDs are `osm:<type>/<id>`, with `#<category>` added when one OSM element is
several categories (`osm:way/7#water`).
