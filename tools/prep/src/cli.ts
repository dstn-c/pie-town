// pie-town prep CLI: GPX → OSM POIs (local extract or Overpass) → route data JSON.
//
//   npm run prep -- --gpx route.gpx --route-id tour-divide-2027 [--corridor 1000]
//                   [--out out/tour-divide-2027.json] [--version N]
//                   [--osm .cache/osm/montana.geojsonseq ...]   (from `npm run extract`)
//                   [--overpass-url URL] [--cache-dir .cache/overpass] [--offline]
//                   [--community sheet.csv ...] [--overrides calls.csv] [--checklist file.csv]
//                   [--race-start YYYY-MM-DD [--race-days N]]
//                   [--update-base https://host/path]  (Karoo checks <base>/<route-id>/latest.json)

import { copyFile, readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildRouteData, type BuildReport } from "./build.ts";
import { importCommunity, type CommunityReport } from "./community.ts";
import { waypointRows } from "./gpx-pois.ts";
import { readTable, toCsv } from "./csv.ts";
import { applyOverrides, baseId, CHECKLIST_COLUMNS, makeChecklist, type OverrideReport } from "./overrides.ts";
import type { Poi } from "./schema.ts";
import { loadHoursChecker, loadOpeningHours, loadTzLookup } from "./deps.ts";
import { expandAll, raceWindow, stringifyRouteData } from "./hours-expand.ts";
import { M_PER_MILE } from "./geo.ts";
import { parseGpx } from "./gpx.ts";
import { loadOsmFiles } from "./osm-file.ts";
import { DEFAULT_OVERPASS_URL, fetchPois, type OsmElement } from "./overpass.ts";
import { buildRoute, overpassChunks, SegmentIndex } from "./route.ts";

const SIMPLIFY_TOLERANCE_M = 100;
const CHUNK_M = 50_000;

const USAGE = `Usage: npm run prep -- --gpx <file> --route-id <id> [options]

  --gpx <file>          Route GPX (track, or route points if no track)
  --route-id <id>       e.g. tour-divide-2027
  --corridor <m>        Max distance from the route, metres (default 1000)
  --out <file>          Output JSON (default out/<route-id>.json)
  --version <n>         Data version (default: previous output's version + 1, else 1)
  --osm <file>          POIs from a local extract (.geojsonseq from "npm run extract");
                        repeatable. Recommended. Without it, POIs come from Overpass
  --overpass-url <url>  Overpass endpoint (default ${DEFAULT_OVERPASS_URL})
  --cache-dir <dir>     Overpass response cache (default .cache/overpass)
  --offline             Use cached Overpass responses only
  --community <file>    Community resupply sheet (CSV), or a GPX whose waypoints are
                        resupply POIs (e.g. a RideWithGPS export with POIs); repeatable
  --overrides <file>    Your edits: a filled-in checklist CSV
  --checklist <file>    Phone-call checklist to write (default out/<route-id>.calls.csv)
  --update-base <url>   Where the route will be published (export-cli --publish-dir, then
                        upload). The Karoo checks <url>/<route-id>/latest.json for newer
                        versions whenever it has a connection
  --race-start <date>   First ride day, YYYY-MM-DD. Precomputes each POI's hours into
                        UTC open/unknown spans for the race window (the Karoo needs these)
  --race-days <n>       Length of the window in days (default 45)

Hours priority: --overrides > --community > OSM.
`;

async function previousVersion(path: string): Promise<number | null> {
  try {
    const v = JSON.parse(await readFile(path, "utf8")).version;
    return Number.isInteger(v) ? v : null;
  } catch {
    return null;
  }
}

function formatReport(
  r: BuildReport,
  community: CommunityReport[],
  overrides: OverrideReport | null,
  pois: Poi[],
  outPath: string,
  checklistPath: string,
): string {
  const count = (c: string) => pois.filter((p) => p.category === c).length;
  const lines = [
    `Wrote ${outPath}`,
    `OSM elements: ${r.elements}, candidates: ${r.candidates}, merged duplicates: ${r.merged}, outside corridor: ${r.outsideCorridor}`,
  ];
  for (const c of community) {
    lines.push(`Community sheet: ${c.rows} rows, ${c.matched} matched, ${c.added} added`);
    if (c.offRoute.length) lines.push(`  more than 5 km off route, skipped: ${c.offRoute.join(", ")}`);
    if (c.noLocation.length) lines.push(`  no lat/lon or mile, skipped: ${c.noLocation.join(", ")}`);
    for (const u of c.unparsedHours) lines.push(`  hours not in OSM syntax, kept as a note: ${u.name}: "${u.hours}"`);
  }
  if (overrides) {
    lines.push(`Overrides: ${overrides.applied} applied, ${overrides.closed.length} marked closed (removed)`);
    for (const id of overrides.unknownIds) lines.push(`  not found in this run (kept in the checklist): ${id}`);
    for (const e of overrides.errors) lines.push(`  ${e.id}: ${e.error}`);
  }
  lines.push(`POIs: food ${count("food")}, water ${count("water")}, lodging ${count("lodging")}, bike ${count("bike")}`);
  const missing = new Set(
    pois.filter((p) => !p.hours && p.category !== "water").map((p) => baseId(p.id)),
  ).size;
  lines.push(`Missing hours: ${missing} (food, lodging, bike). Phone-call checklist: ${checklistPath}`);
  if (r.invalidHours.length) {
    lines.push(`\nUnparseable OSM opening_hours (${r.invalidHours.length}), kept as is; fix in the checklist:`);
    for (const m of r.invalidHours) lines.push(`  ${m.name} (${m.id}): "${m.hours}" — ${m.error}`);
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      gpx: { type: "string" },
      "route-id": { type: "string" },
      corridor: { type: "string", default: "1000" },
      out: { type: "string" },
      version: { type: "string" },
      osm: { type: "string", multiple: true, default: [] },
      "overpass-url": { type: "string", default: DEFAULT_OVERPASS_URL },
      "cache-dir": { type: "string", default: join(".cache", "overpass") },
      offline: { type: "boolean", default: false },
      community: { type: "string", multiple: true, default: [] },
      overrides: { type: "string" },
      checklist: { type: "string" },
      "race-start": { type: "string" },
      "update-base": { type: "string" },
      "race-days": { type: "string", default: "45" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help || !values.gpx || !values["route-id"]) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 2);
  }

  const routeId = values["route-id"];
  if (!/^[a-z0-9][a-z0-9-]*$/.test(routeId)) throw new Error("--route-id: use lowercase letters, digits and dashes");
  const corridorM = Number(values.corridor);
  if (!(corridorM > 0)) throw new Error("--corridor must be a positive number of metres");
  const outPath = values.out ?? join("out", `${routeId}.json`);
  const checklistPath = values.checklist ?? join(dirname(outPath), `${routeId}.calls.csv`);

  let version: number;
  if (values.version !== undefined) {
    version = Number(values.version);
    if (!Number.isInteger(version) || version < 1) throw new Error("--version must be a positive integer");
  } else {
    version = ((await previousVersion(outPath)) ?? 0) + 1;
  }

  const window = values["race-start"] ? raceWindow(values["race-start"], Number(values["race-days"])) : null;

  const [tzLookup, checkHours] = await Promise.all([loadTzLookup(), loadHoursChecker()]);

  const gpx = parseGpx(await readFile(values.gpx, "utf8"));
  const route = buildRoute(gpx.points);
  console.error(
    `Route ${gpx.name ?? "(unnamed)"}: ${gpx.points.length} points, ` +
      `${(route.lengthM / M_PER_MILE).toFixed(1)} mi, ${Math.round(route.gainM)} m gain, ${gpx.waypoints.length} waypoints`,
  );

  const index = new SegmentIndex(route);
  let elements: OsmElement[];
  if (values.osm.length > 0) {
    const r = await loadOsmFiles(values.osm, index, corridorM);
    for (const f of r.reports) console.error(`${f.file}: ${f.features} POI features, ${f.kept} near the route`);
    elements = r.elements;
  } else {
    const chunks = overpassChunks(route, SIMPLIFY_TOLERANCE_M, CHUNK_M);
    elements = await fetchPois(
      chunks.map((c) => c.points),
      corridorM + SIMPLIFY_TOLERANCE_M,
      {
        url: values["overpass-url"],
        cacheDir: values["cache-dir"],
        offline: values.offline,
        log: (m) => console.error(m),
      },
    );
  }

  const { data: built, report, extras } = buildRouteData({
    route,
    elements,
    routeId,
    version,
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    corridorM,
    tzLookup,
    checkHours,
  });
  let data = built;

  const communityReports: CommunityReport[] = [];
  for (const file of values.community) {
    const text = await readFile(file, "utf8");
    if (/\.gpx(\.xml)?$/i.test(file)) {
      const { rows, skipped } = waypointRows(parseGpx(text).waypoints);
      const skip = Object.entries(skipped).map(([k, n]) => `${k} ${n}`).join(", ");
      console.error(`${file}: ${rows.length} resupply waypoints${skip ? `; skipped ${skip}` : ""}`);
      communityReports.push(importCommunity(data.pois, extras, route, index, rows, { tzLookup, checkHours, idPrefix: "gpx" }));
    } else {
      const rows = readTable(text);
      communityReports.push(importCommunity(data.pois, extras, route, index, rows, { tzLookup, checkHours }));
    }
  }

  const overrideRows = values.overrides ? readTable(await readFile(values.overrides, "utf8")) : [];
  const { closedIds, report: overrideReport } = applyOverrides(data.pois, overrideRows, checkHours);

  // The checklist includes closed POIs (so the "closed" edit survives the
  // next round trip); the route JSON does not.
  const checklist = toCsv(
    [...CHECKLIST_COLUMNS],
    makeChecklist(data.pois, extras, overrideRows, new Set(report.invalidHours.map((h) => h.hours))),
  );
  data.pois = data.pois.filter((p) => !closedIds.has(baseId(p.id)));
  // Only warn about bad OSM hours that are still in the output (not closed or replaced).
  report.invalidHours = report.invalidHours.filter((h) => data.pois.some((p) => p.id === h.id && p.hours === h.hours));

  // Expand hours last, after community sheets and overrides have set the final values.
  if (window) {
    const OH = await loadOpeningHours();
    const { pois, ...head } = data;
    data = { ...head, hoursWindow: [window.start, window.end], pois }; // keep the window above the POI list
    const r = expandAll(OH, data.pois, window);
    console.error(
      `Hours window ${new Date(window.start * 60_000).toISOString()} .. ${new Date(window.end * 60_000).toISOString()}: ` +
        `${r.expanded} POIs expanded, ${r.noHours} without hours, ${r.failed.length} could not be evaluated (shown as Unknown)`,
    );
    for (const f of r.failed) console.error(`  ${f.id} ${f.name}: ${JSON.stringify(f.hours)}: ${f.error}`);
  } else {
    console.error("No --race-start: hours are not precomputed; the Karoo falls back to its simple parser (no holidays, seasons or sunrise).");
  }

  if (values["update-base"]) {
    const base = values["update-base"].replace(/\/+$/, "");
    if (!/^https:\/\/[^\s]+$/.test(base)) throw new Error(`--update-base must be an https:// URL, got ${values["update-base"]}`);
    const { pois, ...head } = data;
    data = { ...head, updateUrl: `${base}/${data.routeId}/latest.json`, pois }; // above the POI list, like hoursWindow
  }

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, stringifyRouteData(data));
  await mkdir(dirname(checklistPath), { recursive: true });
  if (values.overrides && resolve(values.overrides) === resolve(checklistPath)) {
    await copyFile(checklistPath, `${checklistPath}.bak`);
  }
  await writeFile(checklistPath, checklist);
  console.log(
    formatReport(report, communityReports, values.overrides ? overrideReport : null, data.pois, outPath, checklistPath),
  );
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
