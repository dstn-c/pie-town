# @pie-town/hours-mcp

Standalone Node 22+ TypeScript MCP server and CLI for **website-based POI `opening_hours` enrichment** with **1-in-N human phone-verification sampling**.

- **Zero AI phone calls**: only fetches store `website` / `contact:website` HTTP(S) URLs.
- **Zero local `npm install`**: uses Node 22 `--experimental-strip-types` and loads `opening_hours` from sibling `tools/prep/node_modules` or `server/node_modules` via `createRequire`.
- **Strict OSM `opening_hours` validation**: matches `server/src/hours.ts` (`getWarnings().length === 0`).
- **1-in-N human spot-check sampling**:
  - High-risk proposals (`closed === true`, overwriting existing non-empty `hours`, low confidence, or extraction warnings) are always routed to `decision: "pending"` for moderator review.
  - Clean new website hours are deterministically routed `1 in N` (default `N = 5`) to `decision: "pending"` with `needsHumanCallCheck: true` so a person can call and verify, while `(N-1)/N` are staged as `decision: "auto"`.
  - Outputs D1-compatible `suggestions` SQL and `/admin/` review JSON.

## MCP Tools

1. `find_stops_missing_hours` — Scans `/server/public/tiles/v2/*.json` or a route JSON file for stops missing `hours` that have a `website` or `contact:website` tag.
2. `fetch_website_hours` — Fetches a store's `http://` or `https://` website URL (optionally following same-origin `/hours`, `/contact`, `/location` subpages when `followSubpages: true`), parses `<script type="application/ld+json">` and text hour blocks, and validates/normalizes into strict OSM `opening_hours`.
3. `stage_hours_batch` — Applies high-risk checks and deterministic 1-in-N spot-check sampling to a batch of stop proposals, returning summary stats, `/admin/` JSON payload, and D1 SQL (`batch.json` / `batch.sql` if `outputDir` is provided).
4. `audit_hours_batch` — Audits a staged `batch.json` for scraping anomalies (happy-hour windows, single-day JSON-LD, AM/PM inversions, lodging dining hours) and optionally cross-checks against a community GPX waypoint file.

## Usage

### Run as stdio MCP server

```bash
cd tools/hours-mcp
npm run mcp
```

### MCP Client Configuration Snippet

```json
{
  "mcpServers": {
    "pie-town-hours": {
      "command": "node",
      "args": [
        "--experimental-strip-types",
        "--no-warnings",
        "tools/hours-mcp/src/mcp.ts"
      ]
    }
  }
}
```

### Run as CLI

```bash
# One-command batch run: scan 100 stops, fetch websites, stage SQL/JSON (all pending for /admin/ review)
npm run run -- --limit 100 --sample-every 5 --user-id 4 --pending-only --out-dir out/batch-100

# Target a specific route JSON file instead of all tiles
npm run run -- --route ../prep/out/tour-divide-2027.json --limit 200 --user-id 4 --pending-only --out-dir out/td

# Audit a staged batch.json and cross-check against a community GPX file
npm run audit -- out/td/batch.json --gpx path/to/route-with-pois.gpx --out-audit out/td/audit.json --out-clean-sql out/td/clean.sql

# Scan local tiles for stops missing hours that have a website
node --experimental-strip-types --no-warnings src/mcp.ts scan --limit 25

# Scan a route JSON file
node --experimental-strip-types --no-warnings src/mcp.ts scan --route ../../path/to/route.json

# Fetch & extract hours from a store website
node --experimental-strip-types --no-warnings src/mcp.ts fetch https://example.com --tz America/Denver --lat 39.74 --lon -104.99

# Stage a batch with 1-in-5 human phone-check sampling
node --experimental-strip-types --no-warnings src/mcp.ts stage proposals.json --sample-every 5 --user-id 4 --pending-only --out-sql batch.sql --out-json batch.json
```

## Development

```bash
cd tools/hours-mcp
npm run typecheck
npm test
```
