// Load a prep-tool route file into the stop store.
//
//   npm run seed -- ../tools/prep/out/fc-steamboat.json --local     (wrangler pages dev database)
//   npm run seed -- ../tools/prep/out/fc-steamboat.json --remote    (the real D1 database)
//     [--name "Fort Collins to Steamboat"] [--race-start 2026-12-09] [--race-days 45]
//
// - Stops are added if new. Existing stops keep their edits (hours, notes, closed): the
//   admin page is the source of truth once a stop is in the store.
// - The route's stop list (route miles, detours, passes) is replaced from the file.
// - The route's version counter starts at the file's version, so the next publish is newer
//   than anything already on Karoos. Then press Publish on the admin page.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    local: { type: "boolean", default: false },
    remote: { type: "boolean", default: false },
    name: { type: "string" },
    "race-start": { type: "string" },
    "race-days": { type: "string" },
    "sql-only": { type: "string" },
  },
});

export function sqlFor(route: any, opts: { name?: string; raceStart?: string | null; raceDays?: number; now: string }): string {
  const q = (v: unknown) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(route.routeId)) throw new Error(`bad routeId ${route.routeId}`);
  let raceStart = opts.raceStart ?? null;
  let raceDays = opts.raceDays ?? 45;
  if (!raceStart && Array.isArray(route.hoursWindow)) {
    raceStart = new Date(route.hoursWindow[0] * 60_000).toISOString().slice(0, 10);
    raceDays = Math.round((route.hoursWindow[1] - route.hoursWindow[0] - 12 * 60) / 1440);
  }
  const out: string[] = [];
  out.push(
    `INSERT INTO routes (id, name, race_start, race_days, current_version, changed_since) VALUES (${q(route.routeId)}, ${q(opts.name ?? route.routeId)}, ${q(raceStart)}, ${raceDays}, ${route.version ?? 0}, 1)` +
      ` ON CONFLICT(id) DO UPDATE SET name = excluded.name, race_start = excluded.race_start, race_days = excluded.race_days,` +
      ` current_version = MAX(routes.current_version, excluded.current_version), changed_since = 1;`,
  );
  out.push(`DELETE FROM route_stops WHERE route_id = ${q(route.routeId)};`);
  const seen = new Set<string>();
  for (const p of route.pois) {
    const stopId = String(p.id).replace(/#p\d+$/, "");
    if (!seen.has(stopId)) {
      seen.add(stopId);
      out.push(
        `INSERT INTO stops (id, name, category, lat, lon, tz, hours, hours_source, hours_verified_at, notes, phone, closed, updated_at, updated_by)` +
          ` VALUES (${[stopId, p.name, p.category, p.lat, p.lon, p.tz, p.hours, p.hours ? p.hoursSource : null, p.hoursVerifiedAt, p.notes, p.phone ?? null, 0, opts.now, "seed"].map(q).join(", ")})` +
          ` ON CONFLICT(id) DO NOTHING;`,
      );
    }
    out.push(
      `INSERT INTO route_stops (route_id, poi_id, stop_id, route_mile, detour_m) VALUES (${[route.routeId, p.id, stopId, p.routeMile, p.detourM ?? 0].map(q).join(", ")});`,
    );
  }
  return out.join("\n") + "\n";
}

if (process.argv[1]?.endsWith("seed.ts")) {
  const file = positionals[0];
  if (!file || (values.local === values.remote && !values["sql-only"])) {
    console.error("Usage: npm run seed -- <route.json> (--local | --remote) [--name ...] [--race-start YYYY-MM-DD] [--race-days N]");
    process.exit(2);
  }
  const route = JSON.parse(readFileSync(file, "utf8"));
  const sql = sqlFor(route, {
    name: values.name,
    raceStart: values["race-start"] ?? null,
    raceDays: values["race-days"] ? Number(values["race-days"]) : undefined,
    now: new Date().toISOString(),
  });
  if (values["sql-only"]) {
    writeFileSync(values["sql-only"], sql);
    console.log(`Wrote ${values["sql-only"]}`);
    process.exit(0);
  }
  const sqlFile = join(tmpdir(), `pie-town-seed-${route.routeId}.sql`);
  writeFileSync(sqlFile, sql);
  console.log(`${route.routeId}: ${route.pois.length} route entries → ${values.local ? "local" : "remote"} D1`);
  const r = spawnSync("npx", ["wrangler", "d1", "execute", "pie-town", values.local ? "--local" : "--remote", "--file", sqlFile, "-y"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
  console.log("Done. Open the admin page and press Publish for this route.");
}
