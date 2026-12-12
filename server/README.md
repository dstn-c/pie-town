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
   - Add public hostnames with paths `admin` and `api` for each of `pietown.bike`,
     `www.pietown.bike`, `pie-town-routes.pages.dev` and `*.pie-town-routes.pages.dev`
     (the last covers preview deployments).
   - Policy: **Allow**, Include → **Emails** → your email address.
   - Login methods: **One-time PIN** is enough (a code emailed to you).
3. Open the application's overview and copy the **Application Audience (AUD) Tag**.
4. In `wrangler.toml` set:
   ```toml
   ACCESS_TEAM_DOMAIN = "<team>.cloudflareaccess.com"
   ACCESS_AUD = "<the AUD tag>"
   ```
5. `npx wrangler pages deploy --branch main` again. Open https://pietown.bike/admin/, sign in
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

## Riders' routes (/my/)

Anyone can open **/my/**, sign in with Strava, pick one of their saved Strava routes (or
upload a GPX) and get it on their Karoo: the page finds the stops from the stop map, the
server saves the route under the rider's account and publishes it to the route list.

- **Stops come from the stop map, not the browser.** A rider's browser only says which
  OpenStreetMap stops the route passes and at which mile; the server looks each one up in its
  map tile and fills in name, hours, time zone and position itself. Stops already in Pie Town
  keep their edits. Riders can't edit stops yet (that's phase 4, with moderation).
- Limits: 20 routes per rider, 4,000 stops per route. Riders can delete their routes or their
  whole account (which also disconnects Strava and deletes their routes; shared stops stay).
- **No names.** Strava sends the athlete's name at sign-in; Pie Town drops it. Each rider gets a
  random tag ("Rider 3F9A"), which is what moderators, history lines and the Karoo route list
  show. The account key is an HMAC of the Strava athlete id; the raw id lives only inside the
  encrypted tokens (needed to list their routes). Moderators identify a rider by tag + `#id`,
  with their applied/rejected counts, and can trust or block that account.
- Strava tokens are stored encrypted (key derived from the client secret); sessions are
  random cookies whose SHA-256 is stored. Moderators still use Cloudflare Access on /admin.
  Changing the Strava client secret changes every account key: riders would get new, empty
  accounts on their next sign-in.

Setup (once):
1. Strava app at strava.com/settings/api: website `https://pietown.bike`,
   callback domain `pietown.bike`. Sign-in only works on that domain (the redirect uses the
   address the rider is on). Its Client ID is in `wrangler.toml`.
2. **`strava-secret.bat`**: paste the Client Secret (stored as a Cloudflare secret).
3. **`update.bat`** (applies migration 0005 and deploys).

New Strava apps allow only their owner to sign in until Strava approves more athletes
(Strava developer settings → request a capacity increase).

## Riders' fixes and moderation

Signed-in riders can fix shared stops on /my/ (**Fix a stop**): hours, a note, or "closed",
saying whether they called or were there. A fix goes live when:

- the rider is **trusted** (you marked them), or
- a **second rider** independently sends the same fix, or
- you **approve** it: admin page → **Suggestions** (badge = waiting). Approve, Approve + trust
  rider, Reject, or Reject + block rider (blocked riders are signed out and can't sign in).

Every change (yours, riders', reverts) is in the stop's **History** with who made it; **Undo**
puts that field back (refused if it changed again since: undo the later change first).
Applied fixes mark the routes through that stop as changed; they reach Karoos at each route's
next Publish (riders publish their own routes on /my/). Limit: 100 suggestions per rider per day.

## Stop map (tiles)

"Add route", /my/, and the Karoo read `/tiles/v2/*`: OpenStreetMap extracts cut into
quarter-degree cells (one small JSON file each with time zones looked up). Tiles are served
from the Cloudflare R2 bucket `pie-town-tiles` (key prefix `v2/`, with automatic fallback to
Pages static assets for local dev) and are not kept in git.

One-time R2 setup:

```powershell
npx wrangler r2 bucket create pie-town-tiles
```

Updating tiles after extracting new or refreshed regions:

1. `run-extract.bat` (or `npm run extract` in `tools/prep`) for fresh OSM data, any regions.
2. **`tiles.bat`**: writes `.tiles/v2` (outside `public/` so Pages deploys stay ~35 files) from those extracts.
3. **`tiles-upload.bat`**: builds `squares.txt`, `hours/`, and `regions.json`, then
   incrementally uploads only new or changed files to R2 (tracks SHA-256 hashes in
   `.tiles/v2/.r2-uploaded.json`; supports `--dry-run`, `--all`, and `--local`).

Code deploys (**`update.bat`**) skip tile builds and uploads by default so Pages deploys stay
fast (pass `--with-tiles` if you want to build and upload tiles in the same run).

A route that leaves the extracted regions gets a warning ("outside the stop map"). Coverage is
approximate at region edges (a whole cell counts as covered if the extract reaches into it).

## Security notes

From the 2026-12-10 review (findings and fixes in PR #27):
- Moderator writes (`/api`, non-GET) must come from this site's own pages (Origin check), like
  the rider API: Cloudflare Access signs in with a cookie, so this blocks cross-site forms.
  Belt and braces: in Zero Trust → Access → Applications → Pie Town admin → Settings, set the
  cookie's SameSite to Lax.
- Riders: daily budgets per account (`src/budget.ts`: imports, prepares, publishes, new routes,
  Strava calls), at most 9 passes of one stop per route, fixes apply by agreement only between
  accounts 3+ days old and never close a stop; the admin Suggestions dialog lists fixes applied
  without a moderator in the last 7 days.
- A rider's route is never auto-published until its owner publishes it once.
- Static files skip Functions (`public/_routes.json`), so they don't count toward the 100k/day
  Functions quota; `/catalog` reads counts stored at publish time.
- Old deployments (`<hash>.pie-town-routes.pages.dev`) keep running old code against the live
  database: delete them in the dashboard (Workers & Pages → pie-town-routes → Deployments).
  `PUBLIC_BASE_URL` keeps route files pointing at the main address whatever host published.

## Auto-publish

Approved fixes and moderator edits go out without anyone pressing Publish: a small scheduled
Worker (`cron/`, `pie-town-cron`) runs every hour and asks the site (`POST /internal/autopublish`,
shared `CRON_SECRET`) to publish each route whose stops changed and have been quiet for 30 minutes,
one small step per request so it fits the free CPU limit. The admin page's **Auto-publish** box
turns it off for a route (e.g. while you rework a race list); Publish by hand still works.

Setup, once: **`cron-setup.bat`** (deploys the Worker, sets the secret on it and on the site), then
**`update.bat`**. Worker logs: Cloudflare dashboard → Workers & Pages → pie-town-cron → Logs.

## Change feed

Publish records which stop entries changed in each version. A Karoo on version N asks
`changes?since=N` and gets just those entries plus removed ids (Tour Divide test: 3 edits =
1.6 KB vs 518 KB for the full file), applies them, and has exactly the new version. Answers:
`410` if N predates change tracking (first publish after this feature is the baseline) and
`413` if the changes exceed 90 KB (e.g. new race dates change every stop's hours); in both
cases the Karoo falls back to the full file, downloaded in ≤ 90 kB pieces (works over the phone).

## Updating the server

Pushes to `main` that touch `server/` automatically test and deploy Cloudflare Pages via
`.github/workflows/deploy-server.yml` (requires GitHub Actions secrets `CLOUDFLARE_API_TOKEN`
with **Cloudflare Pages: Edit** + **D1: Edit** and `CLOUDFLARE_ACCOUNT_ID`). Pending D1
migrations are **not** applied automatically on push — if a push adds a migration, the workflow
halts cleanly until you either run `npm run migrate:remote` locally or trigger **Deploy Server**
manually with **Apply pending D1 migrations** checked.

You can also still deploy from your PC at any time by double-clicking **`update.bat`** (which
applies any new database migrations and deploys to `main`). Stop-map tiles live in R2 and are
updated separately via **`tiles-upload.bat`**.

## Look and feel

The site follows the **Pie Town design system** (colours, type, components, voice; a design system
artifact in Claude). `design/tokens.json` is a copy of its tokens; `npm run css` turns it into
`public/css/tokens.css` (Daylight by default, Night with the device's dark mode). Components are
the `pt-*` classes in `public/css/site.css`; fonts (Fraunces, Public Sans, IBM Plex Mono, OFL) are
self-hosted in `public/fonts/`, so the pages' CSP stays `'self'`. Change a colour in the design
system, copy its `tokens.json` here, run `npm run css`, deploy.

## Local development

```powershell
copy .dev.vars.example .dev.vars   # DEV_NO_AUTH=1: skip Access on localhost only
npm run migrate:local
npm run seed -- ..\tools\prep\out\fc-steamboat.json --local
npm run dev                         # http://localhost:8788/admin/ and /my/
node test/mock-strava/server.mjs route.gpx   # stand-in Strava for /my/ (see .dev.vars.example)
npm test                            # Access tokens, strict hours, publish, seed
```

## Notes

- Sun-relative hours (`sunrise-sunset`) can't be computed in a Worker (no local time zone);
  they publish as unknown. The prep tool still evaluates them.
- `PUBLIC_BASE_URL` (optional var) fixes the address written into route files'
  `updateUrl`; by default it's the site's address with any `<hash>.` deployment prefix removed.
