---
name: verify-hours-batch
description: >-
  Audits and cross-checks scraped Pie Town POI opening_hours batches before loading
  them into Cloudflare D1. Use when verifying a batch.json from tools/hours-mcp,
  re-fetching failed or suspicious stops from subpages or secondary sources,
  cross-checking against community GPX/CSV waypoints, or cleaning batch.sql for /admin/ review.
---

# Verify Pie Town Hours Batch

Use this workflow to catch scraping glitches (Happy Hour windows, single-day JSON-LD, AM/PM inversions, lodging stops given restaurant hours) and cross-check uncertain stops against independent, ToS-safe sources before loading `batch.sql` into D1.

## Policy & Data Rules

- **Never** make automated phone calls; only flag `1-in-N` spot-checks for human phone verification.
- **Never** call the Google Places API to cache or store `opening_hours` in D1 or offline route bundles (prohibited by Google Maps Platform ToS §3.2.3).
- **Approved verification sources**:
  1. Official store website landing page and same-origin subpages (`/hours`, `/contact`, `/location`, `/about`).
  2. Curated community GPX / CSV resupply waypoints (e.g., Bikepacking.com / RideWithGPS exports).
  3. Live web search (`search_web`) pointing to official brand store locators, municipal/tourism pages, or independent public business pages to cross-check conflicts.
- All accepted hours **must** pass strict `opening_hours.js` validation (`getWarnings().length === 0`, canonical 24-hour OSM syntax).

## Procedure

### 1. Run the Automated Audit

Run `audit_hours_batch` via the `pie-town-hours` MCP server (or CLI in `tools/hours-mcp/`):

```powershell
cd tools/hours-mcp
npm run audit -- out/<batch>/batch.json --gpx <optional-community.gpx> --out-audit out/<batch>/audit.json --out-clean-sql out/<batch>/clean.sql
```

Inspect `summary` and `needsReview`:
- `single_day_schedule`: only 1 day covered (usually incomplete JSON-LD).
- `short_window_happy_hour`: all windows `<= 3` hours (likely Happy Hour or partial shift).
- `evening_only_inversion`: daytime weekday hours paired with a sudden `>= 19:00` weekend start (AM/PM flip).
- `lodging_dining_hours`: `#lodging` / `lodging` stop given daytime/evening dining hours.
- `gpxMatch.status === "conflict"`: website hours disagree with the community GPX waypoint.

### 2. Re-fetch & Cross-Check Flagged or Failed Stops

For each item in `needsReview` (and optionally high-priority stops in `run-report.json` that returned `noHoursCount` or `errorCount`):

1. **Try official subpages first**: call `fetch_website_hours` with `followSubpages: true` (checks up to 3 same-origin `/hours`, `/contact`, `/location` pages).
2. **Cross-check a second independent source**:
   - Check if the community GPX `<desc>` has hours for that exact stop (match by `gpx:<slug>` or same category + `<200m` + name match).
   - Run `search_web` with `"<Business Name>" "<Town/State>" hours` to confirm main operating hours vs. Happy Hour / seasonal schedules from official locator or local pages.
3. **Decide per stop**:
   - **Confirmed & clean** (two sources agree, or official subpage resolves the anomaly): update `proposedHours` with normalized OSM syntax and cite the source in `comment`.
   - **Wrong category** (e.g., `#lodging` receiving restaurant hours): **drop** the entry from the batch.
   - **Still uncertain or seasonal**: either drop it or keep it as `pending` with `confidence: "low"` and the phone number in `comment` for human verification.

### 3. Re-Stage Clean Batch Files

Re-stage the verified items via `stage_hours_batch` (or `tools/hours-mcp/src/sampler.ts`) with:
- `userId: 4` (`Rider 4E2B (#4)`, the dedicated automated scout account in D1 — never `NULL` / `"deleted account"`).
- `sampleEvery: 5` (retains deterministic 1-in-5 human call spot-checks).
- `pendingOnly: true` when staging for `/admin/` review (so approvals run through `decide()` → `applyEdit()`).
- Include full stop metadata (`name`, `category`, `lat`, `lon`, `tz`) so `batch.sql` emits `INSERT INTO stops (...) ON CONFLICT(id) DO NOTHING;` before each suggestion.

### 4. Verify & Present Triage Summary

1. Confirm `batch.sql` has valid SQL and zero unvalidated hours strings.
2. Present a concise summary to the user:
   - Total stops verified & ready vs. dropped.
   - A short table of **only** the stops that were corrected, had source conflicts, or were selected for `1-in-5` human call verification.
   - The single Wrangler command to load `batch.sql` into D1 when the user is ready (do **not** run remote D1 writes without explicit confirmation):
     ```powershell
     cd server
     npx wrangler d1 execute pie-town --remote --file ..\tools\hours-mcp\out\<batch>\batch.sql
     ```
