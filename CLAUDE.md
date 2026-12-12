# Agent notes

Read this first, then `docs/PLAN.md` (§5c is the current direction) and the README.

## Working rules

- The plan and task tracker live in `docs/PLAN.md`. When you finish a task, tick its checkbox
  (`[x]`); mark in-progress work `[~]`. When a design decision is made, add a row to the
  Decisions log (§8).
- Offline-first: nothing on the Karoo may require connectivity to work once its data is saved.
- Work on a branch and open a pull request (`gh api repos/dstn-c/pie-town/pulls ...`;
  `gh pr create` doesn't work in Claude sessions). **Never merge a PR unless the owner says so
  in chat.** Never force-push or rewrite history.
- Never commit secrets: `.dev.vars`, `STRAVA_CLIENT_SECRET`, `CRON_SECRET`, Cloudflare tokens,
  `gpr.key`, keystores. Intentionally public (fine to commit): Access team
  `fancy-feather-090b.cloudflareaccess.com` and its AUD, D1 id
  `6ecaf01e-28a3-480e-bddd-b2cb7545b5bb`, Strava client ID `305574`, the site URL,
  `privacy@` / `pietown@dustinchristy.com`.
- Privacy: no rider names stored (random "Rider XXXX" tags, hashed athlete ids). A rider's
  route never leaves the Karoo. Don't add anything that stores more about riders without
  updating `server/public/privacy/` first.
- Deploys are automatic: merging to `main` runs `.github/workflows/deploy-server.yml` when
  `server/` code, `public/`, migrations or config change (typecheck + tests, then
  `wrangler pages deploy`, then a smoke check of pietown.bike). If D1 migrations are pending it
  stops instead of applying them; the owner applies them (`npm run migrate:remote`, or re-run the
  workflow with "Apply pending D1 migrations"). Stop-map tiles are NOT deployed by CI; the owner
  uploads them with `server\tiles-upload.bat`. `server\update.bat` is a manual fallback.
  Karoo releases build from `v*` tags (`karoo-release.yml`). After a merge, tell the owner it
  auto-deploys rather than asking him to deploy. Don't probe write endpoints on the live site.
- Keep Workers Free limits in mind: 10 ms CPU per request, 100k Functions requests/day, D1
  ~5M reads / 100k writes per day. Heavy work goes to deploy-time scripts or the device.
- Pie Town is built largely with AI; the site's /about/ page and the README say so.

## Where things are (2026-12-10)

**Product:** a Hammerhead Karoo extension that shows which resupply stops (food, water,
lodging, bike) along whatever route the Karoo is navigating will be open on arrival, plus a
Cloudflare Pages site where riders fix stops. Karoo is ~1% of Tour Divide riders; a phone app
(Expo) and a Garmin field are parked in PLAN §5d until the Karoo version is finished and ridden.

**Karoo (`karoo/`, Kotlin, karoo-ext 1.1.9):**
- `core/` (pure Kotlin, JVM tests): `match/` (polyline decode, `RouteMatcher`/`SegmentIndex`
  corridor snapping, `StopBuilder` + `Classify` = Kotlin copy of tools/prep's rules and tested
  to give identical stops, `Fixes`), `hours/` (`SimpleHoursEvaluator` reads ~96% of OSM
  opening_hours; `SquareHours` + `LayeredHoursEvaluator` use server spans for the rest),
  `eta/`, `status/` (`ResupplySummary.ahead` for the Stops ahead list).
- `app/` (`dev.pietown`): `NavigatedLine` (reads `NavigatingRoute.routePolyline`),
  `NavigatedStops` (downloads stop-map squares + `/fixes` + hours files along the line, caches a
  week, builds stops; also region downloads), `ResupplyTracker` (position; off-route uses the
  Karoo's way back: rejoinDistance is the way back's LENGTH, join point = route length −
  (to go − way back)), fields `ResupplyView` / `StopsAheadView`, `StopsActivity` (tap →
  LaunchPinDrop), `StopsMapLayer` (pins + gold detour lines), `RegionsActivity`, `MainActivity`
  (status screen with a Position line for debugging).
- A Pie Town route file is only a fallback when the Karoo sends no route line.

**Server (`server/`, Pages Functions + D1):** public `/catalog`, `/fixes?cells=…`, route files;
riders `/my/` (Strava sign-in, suggestions), moderators `/admin/` + `/api` (Cloudflare Access);
`/internal/autopublish` via the cron Worker. The site nav is defined once in `scripts/nav.mjs`;
edit it there and run `node scripts/nav.mjs`, not each page. Stop map served from R2 `pie-town-tiles` under `v2/`
(staged locally in `server/.tiles/v2/`, not in git; built by `tools/prep` `npm run tiles`, uploaded
by `tiles-upload.bat`). Tile metadata scripts run by `tiles-upload.bat`: `scripts/squares-list.mjs`
(squares.txt + split squares over 80 KB into `parts/`, because Karoo downloads are capped at 100 KB),
`scripts/hours-spans.ts` (120 days of spans for hours the Karoo can't read → `hours/`),
`scripts/regions.mjs` (`regions.json`), and `scripts/upload-tiles.mjs`.

**Prep tool (`tools/prep/`, TypeScript, Node 22):** OSM extracts, GPX matching, opening hours,
route files, the stop map tiles; its matcher is bundled for the website (`npm run bundle`).

**Status:** PRs #28–#36 merged (on-device matching, fixes, hours, map pins, Regions). The
owner hasn't ridden with the on-device build yet; the app module is compiled only by the owner
in Android Studio (open the `karoo` folder). Next: field-test fixes; then PLAN §5c step 5
(website: rework /my/ around fixing stops, an extension download link, email sign-in).

## Checks before a PR

- Server: `cd server && npm test && npx tsc --noEmit -p .`
- Prep: `cd tools/prep && npm test && npx tsc -p .`
- Karoo core: `cd karoo && ./gradlew :core:test` (or compile `core/src` with kotlinc 2.0 and run
  the tests). The Android app needs Android Studio and a GitHub Packages token for karoo-ext.
- Local site: `cd server && npx wrangler pages dev --local --port 8788` with `.dev.vars`
  (`DEV_NO_AUTH=1`, `STRAVA_CLIENT_SECRET=dev-secret`, `CRON_SECRET=…`); mock Strava in
  `server/test/mock-strava/`.
- Test fixtures for Fort Collins → Steamboat leave out the route's first 2 km (owner's home
  area); keep it that way if you regenerate them.
