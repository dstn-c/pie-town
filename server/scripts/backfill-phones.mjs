// Backfill D1 `stops.phone` for existing `osm:*` stops from local stop-map tiles (server/.tiles/v2).
//
//   node scripts/backfill-phones.mjs --remote
//   node scripts/backfill-phones.mjs --local
//   node scripts/backfill-phones.mjs --remote --dry-run
//   node scripts/backfill-phones.mjs --remote --sql-only backfill-phones.sql
//
// Only fills stops where `phone IS NULL` (never overwrites moderator or rider edits).
// Deletes stale `stop_fragments` for updated stops and marks affected routes `changed_since = 1`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const TILE_DEG = 0.25;
const OSM_ID = /^osm:(node|way|relation)\/(\d{1,15})(?:#(?:food|water|lodging|bike))?$/;
const PHONE_RE = /^[+\d\s().\-\/#,]+(?:\s*(?:ext\.?|x)\s*\d{1,6})?$/i;

const cellOf = (lat, lon) => `${Math.floor(lat / TILE_DEG)}_${Math.floor(lon / TILE_DEG)}`;

export function cleanPhone(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.length > 40) return null;
  const digits = cleaned.replace(/\D/g, "");
  if (!PHONE_RE.test(cleaned) || digits.length < 7 || digits.length > 20) return null;
  return cleaned;
}

function sqlQuote(v) {
  return `'${String(v).replace(/'/g, "''")}'`;
}

function runWrangler(args, capture = false) {
  const here = dirname(fileURLToPath(import.meta.url));
  const localWrangler = resolve(here, "..", "node_modules", "wrangler", "bin", "wrangler.js");
  const r = existsSync(localWrangler)
    ? spawnSync(process.execPath, [localWrangler, ...args], {
        stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      })
    : spawnSync("npx", ["wrangler", ...args], {
        stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
        shell: process.platform === "win32",
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
  if (r.status !== 0) process.exit(r.status ?? 1);
  return r.stdout ?? "";
}

function loadTile(tilesDir, cell, cache) {
  if (cache.has(cell)) return cache.get(cell);
  const path = join(tilesDir, `${cell}.json`);
  if (!existsSync(path)) {
    cache.set(cell, null);
    return null;
  }
  const recs = JSON.parse(readFileSync(path, "utf8"));
  const map = new Map();
  for (const rec of recs) map.set(`${rec[0]}/${rec[1]}`, rec);
  cache.set(cell, map);
  return map;
}

export function buildBackfillSql(updates) {
  if (updates.length === 0) return "";
  const lines = [];
  for (const { id, phone } of updates) {
    lines.push(`UPDATE stops SET phone = ${sqlQuote(phone)} WHERE id = ${sqlQuote(id)} AND phone IS NULL;`);
  }
  // Clear cached fragments and mark affected routes dirty in small IN(...) chunks.
  for (let i = 0; i < updates.length; i += 100) {
    const ids = updates.slice(i, i + 100).map((u) => sqlQuote(u.id)).join(", ");
    lines.push(`DELETE FROM stop_fragments WHERE stop_id IN (${ids});`);
    lines.push(`UPDATE routes SET changed_since = 1 WHERE id IN (SELECT DISTINCT route_id FROM route_stops WHERE stop_id IN (${ids}));`);
  }
  return lines.join("\n") + "\n";
}

function main() {
  const { values } = parseArgs({
    options: {
      local: { type: "boolean", default: false },
      remote: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "sql-only": { type: "string" },
      "tiles-dir": { type: "string" },
    },
  });

  if (values.local === values.remote) {
    console.error("Usage: node scripts/backfill-phones.mjs (--local | --remote) [--dry-run] [--sql-only file.sql] [--tiles-dir dir]");
    process.exit(2);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const tilesDir = resolve(values["tiles-dir"] ?? join(here, "..", ".tiles", "v2"));
  if (!existsSync(tilesDir)) {
    console.error(`Tiles directory not found: ${tilesDir}`);
    process.exit(1);
  }

  const modeFlag = values.local ? "--local" : "--remote";
  console.log(`Querying stops without phone from ${values.local ? "local" : "remote"} D1…`);
  const out = runWrangler(
    ["d1", "execute", "pie-town", modeFlag, "--json", "--command", "SELECT id, lat, lon FROM stops WHERE id LIKE 'osm:%' AND phone IS NULL"],
    true,
  );
  const jsonStart = out.indexOf("[");
  if (jsonStart < 0) {
    console.error("Unexpected wrangler output:", out.slice(0, 400));
    process.exit(1);
  }
  const parsed = JSON.parse(out.slice(jsonStart));
  const rows = parsed?.[0]?.results ?? [];
  console.log(`Found ${rows.length} osm:* stops with phone IS NULL.`);

  const tileCache = new Map();
  const updates = [];
  let missingTiles = 0;
  let skippedInvalid = 0;

  for (const row of rows) {
    const m = OSM_ID.exec(row.id);
    if (!m) continue;
    const cell = cellOf(row.lat, row.lon);
    const tile = loadTile(tilesDir, cell, tileCache);
    if (!tile) {
      missingTiles++;
      continue;
    }
    const rec = tile.get(`${m[1][0]}/${m[2]}`);
    if (!rec) continue;
    const tags = rec[4] ?? {};
    const raw = tags.phone ?? tags["contact:phone"];
    if (!raw) continue;
    const phone = cleanPhone(raw);
    if (!phone) {
      skippedInvalid++;
      continue;
    }
    updates.push({ id: row.id, phone });
  }

  console.log(`Matched ${updates.length} phone numbers (${missingTiles} stops without local tile, ${skippedInvalid} invalid OSM phone values skipped).`);
  if (updates.length === 0) return;

  const sql = buildBackfillSql(updates);
  if (values["sql-only"]) {
    writeFileSync(values["sql-only"], sql);
    console.log(`Wrote ${values["sql-only"]} (${updates.length} updates).`);
    return;
  }
  if (values["dry-run"]) {
    console.log("Dry run — sample updates:");
    for (const u of updates.slice(0, 10)) console.log(`  ${u.id} -> ${u.phone}`);
    return;
  }

  const sqlFile = join(tmpdir(), `pie-town-backfill-phones-${Date.now()}.sql`);
  writeFileSync(sqlFile, sql);
  console.log(`Applying ${updates.length} phone updates to ${values.local ? "local" : "remote"} D1…`);
  runWrangler(["d1", "execute", "pie-town", modeFlag, "--file", sqlFile, "-y"]);
  console.log("Backfill complete. Stale stop_fragments cleared; routes marked changed_since = 1.");
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
