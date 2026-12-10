# Pie Town server (`server/`)

The admin page for editing stop hours, and the route files the Karoo downloads, on one
Cloudflare Pages project (`pie-town-routes`) with a D1 database.

| Path | Who | What |
|------|-----|------|
| `/<routeId>/latest.json`, `/<routeId>/<routeId>.v<N>.json` | Karoos, public | Published route files (same URLs as the static site before) |
| `/<routeId>/changes?since=N` | Karoos, public | Only what changed after version N (a few KB): fits the phone link mid-ride |
| `/admin/` | you, behind Cloudflare Access | Edit hours, notes, closed; publish a new version |
| `/api/*` | the admin page, behind Access | JSON API; refuses everything until Access is configured |

Stops live in D1 keyed by stop id (`osm:node/…`), not by route (PLAN Decisions 2026-12-09),
so an edit applies to every route that passes the stop. **Publish** rebuilds a route's file
from the stops (hours spans computed in the Worker with the same code as the prep tool) as a
new immutable version; Karoos following it pick it up on their next check.

## First deploy (from your PC, in this folder)

You need Node 22+ (`node --version`) and the Cloudflare login wrangler already has.

```powershell
cd <your clone>\server
npm install

# 1. Create the database, then paste the database_id it prints into wrangler.toml
npx wrangler d1 create pie-town

# 2. Create the tables
npm run migrate:remote

# 3. Load a route built by the prep tool (keeps edits if a stop is already there)
npm run seed -- ..\tools\prep\out\fc-steamboat.json --remote --name "Fort Collins to Steamboat"

# 4. Deploy (replaces the static site on pie-town-routes.pages.dev)
npx wrangler pages deploy --branch main
```

`--branch main` matters: without it wrangler names the deployment after the current git
branch (e.g. `server/admin`) and makes it a **preview**
(`server-admin.pie-town-routes.pages.dev`), leaving the main site unchanged.

Until you press **Publish** on the admin page, `latest.json` answers 404 and Karoos keep the
file they have. The seed sets the route's version counter to the file's version, so the first
publish is newer than anything already on a Karoo.

## Lock the admin page (Cloudflare Access)

The admin API refuses every request until this is done.

1. In the Cloudflare dashboard open **Zero Trust**. The first time, pick a team name (this
   gives `<team>.cloudflareaccess.com`) and the **Free** plan (up to 50 users).
2. **Access → Applications → Add an application → Self-hosted.**
   - Name: `Pie Town admin`
   - Add two public hostnames: `pie-town-routes.pages.dev` with path `admin`, and
     `pie-town-routes.pages.dev` with path `api`.
   - Policy: **Allow**, Include → **Emails** → your email address.
   - Login methods: **One-time PIN** is enough (a code emailed to you).
3. Open the application's overview and copy the **Application Audience (AUD) Tag**.
4. In `wrangler.toml` set:
   ```toml
   ACCESS_TEAM_DOMAIN = "<team>.cloudflareaccess.com"
   ACCESS_AUD = "<the AUD tag>"
   ```
5. `npx wrangler pages deploy --branch main` again. Open https://pie-town-routes.pages.dev/admin/, sign in
   with the emailed code, and the route list loads.

Both locks matter: Access keeps strangers away from the page, and every API call also checks
Access's signed token itself (`src/access.ts`), so a misconfigured Access app can't open it up.

## Everyday use

- Edit a stop: pick the route, filter (e.g. **Missing hours**), tap a stop, fill in hours in
  OpenStreetMap syntax. Loose input like `7am-9pm daily` is refused with a one-click
  suggestion (`Mo-Su 07:00-21:00`); the preview shows the next 7 days in the stop's time zone.
  Typed hours default to source **Phone call**.
- **Closed** leaves a stop out of route files (history kept).
- **Publish** when you're done editing: Karoos see the new version within 30 minutes, or right
  away with **Check for update** on the Karoo. Each stop's route-file entry (with its hours
  spans) is precomputed when you save it, so publishing stays within Workers Free's 10 ms
  CPU per request even for the Tour Divide. Right after loading a route, Publish first shows
  "Preparing n/N…" while it fills in the missing entries a few at a time (~2 s for the Tour
  Divide). The 5 newest versions of each route are kept.
- **+ Add route**: pick a GPX; the page finds the stops from the stop map (below) in your
  browser, then saves the route and its stops. Stops other routes already have keep their
  edits, so hours added for one route help every route through that town. Then **Publish**
  and the route appears in the Karoo's route list. (The prep tool + `seed.bat` still works,
  e.g. to merge a community GPX of POIs.)

## Stop map (tiles)

"Add route" reads `public/tiles/v1/`: the OpenStreetMap extracts cut into half-degree cells
(one small JSON file each, ~11 MB in all for the Tour Divide states, cached by Cloudflare).
They're generated on your PC and uploaded with each deploy, not kept in git:

1. `run-extract.bat` (or `npm run extract` in tools/prep) for fresh OSM data, any regions.
2. **`tiles.bat`**: writes `public/tiles` from those extracts.
3. **`update.bat`** deploys them.

A route that leaves the extracted regions gets a warning ("outside the stop map"). Coverage is
approximate at region edges (a whole cell counts as covered if the extract reaches into it).

## Change feed

Publish records which stop entries changed in each version. A Karoo on version N asks
`changes?since=N` and gets just those entries plus removed ids (Tour Divide test: 3 edits =
1.6 KB vs 518 KB for the full file), applies them, and has exactly the new version. Answers:
`410` if N predates change tracking (first publish after this feature is the baseline) and
`413` if the changes exceed 90 KB (e.g. new race dates change every stop's hours); in both
cases the Karoo falls back to the full file, downloaded in ≤ 90 kB pieces (works over the phone).

## Updating the server

After new server code arrives, double-click **`update.bat`**: it applies any new database
migrations (answer `y` if asked) and deploys to the main site.

## Local development

```powershell
copy .dev.vars.example .dev.vars   # DEV_NO_AUTH=1: skip Access on localhost only
npm run migrate:local
npm run seed -- ..\tools\prep\out\fc-steamboat.json --local
npm run dev                         # http://localhost:8788/admin/
npm test                            # Access tokens, strict hours, publish, seed
```

## Notes

- Sun-relative hours (`sunrise-sunset`) can't be computed in a Worker (no local time zone);
  they publish as unknown. The prep tool still evaluates them.
- `PUBLIC_BASE_URL` (optional var) fixes the address written into route files'
  `updateUrl`; by default it's the site's address with any `<hash>.` deployment prefix removed.
