// Cut the regional extracts into map tiles for the website (PLAN §5b phase 2).
//
//   npm run tiles -- --osm .cache/osm/us_colorado.geojsonseq --osm ... [--out ../../server/.tiles]
//   npm run tiles -- --all [--from <dir>]   (every .geojsonseq in .cache/osm, or in <dir>)
//
// Writes <out>/v2/<cell>.json (stops in one TILE_DEG cell) and <out>/v2/index.json
// (covered cells and their counts, sources). Re-run after `npm run extract`, then run tiles-upload.bat.

import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { loadTzLookup } from "./deps.ts";
import { parseLine } from "./osm-file.ts";
import { cellOf, cellsInBox, TILE_DEG, TILE_FORMAT, toRecord, type TileIndex, type TileRecord } from "./tiles.ts";

const { values } = parseArgs({
  options: {
    osm: { type: "string", multiple: true, default: [] },
    all: { type: "boolean", default: false },
    from: { type: "string" },
    out: { type: "string", default: join("..", "..", "server", ".tiles") },
  },
});

const CACHE = values.from ?? join(".cache", "osm");
let files = values.osm;
if (values.all) files = (await readdir(CACHE)).filter((f) => f.endsWith(".geojsonseq")).sort().map((f) => join(CACHE, f));
if (files.length === 0) {
  console.error(values.all ? `No .geojsonseq files in ${CACHE}; run npm run extract first` : "Usage: npm run tiles -- --all [--from dir] | --osm <file.geojsonseq> [--osm ...] [--out dir]");
  process.exit(2);
}

const tzLookup = await loadTzLookup();
const byKey = new Map<string, TileRecord>();
const covered = new Set<string>();
for (const file of files) {
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity, n = 0, kept = 0;
  for await (const line of createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity })) {
    const el = parseLine(line);
    if (!el) continue;
    n++;
    const rec = toRecord(el, tzLookup);
    if (!rec) continue;
    kept++;
    const [, , lat, lon] = rec;
    minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
    byKey.set(`${rec[0]}/${rec[1]}`, rec);
  }
  if (kept) for (const c of cellsInBox(minLat, minLon, maxLat, maxLon)) covered.add(c);
  console.log(`${basename(file)}: ${n} features, ${kept} resupply stops`);
}

const cells = new Map<string, TileRecord[]>();
for (const rec of byKey.values()) {
  const c = cellOf(rec[2], rec[3]);
  let list = cells.get(c);
  if (!list) cells.set(c, (list = []));
  list.push(rec);
}

// Sources: the extract's SOURCES.txt (region + download date) if present.
const sources: string[] = [];
for (const dir of new Set(files.map((f) => dirname(f)))) {
  try {
    sources.push(...(await readFile(join(dir, "SOURCES.txt"), "utf8")).split(/\r?\n/).filter(Boolean));
  } catch { /* none */ }
}

const outDir = join(values.out, `v${TILE_FORMAT}`);
// Preserve incremental R2 upload manifests across rebuilds so unchanged tiles aren't re-uploaded.
const preservedManifests = new Map<string, string>();
for (const name of [".r2-uploaded.json", ".r2-uploaded-local.json"]) {
  try {
    preservedManifests.set(name, await readFile(join(outDir, name), "utf8"));
  } catch { /* none yet */ }
}
await rm(values.out, { recursive: true, force: true }); // older formats too
await mkdir(outDir, { recursive: true });
for (const [name, content] of preservedManifests) {
  await writeFile(join(outDir, name), content);
}
let bytes = 0;
for (const [c, list] of cells) {
  list.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  const body = JSON.stringify(list);
  bytes += body.length;
  await writeFile(join(outDir, `${c}.json`), body);
}
const index: TileIndex = {
  format: TILE_FORMAT,
  tileDeg: TILE_DEG,
  builtAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  sources: sources.length ? sources : files.map((f) => basename(f)),
  cells: Object.fromEntries([...covered].sort().map((c) => [c, cells.get(c)?.length ?? 0])),
};
for (const [c, list] of cells) if (!(c in index.cells)) index.cells[c] = list.length;
await writeFile(join(outDir, "index.json"), JSON.stringify(index));
// squares.txt and the split pieces for the Karoo are written by server/scripts/squares-list.mjs (update.bat).
const biggest = Math.max(...[...cells.values()].map((l) => JSON.stringify(l).length));
console.log(
  `${byKey.size} stops in ${cells.size} tiles (${Object.keys(index.cells).length} cells covered), ` +
    `${(bytes / 1e6).toFixed(1)} MB total, largest ${(biggest / 1024).toFixed(0)} KB → ${outDir}`,
);
