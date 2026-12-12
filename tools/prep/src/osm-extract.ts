// Builds the local OSM source for the prep tool:
//
//   Geofabrik region extract (.osm.pbf, cached, md5-checked)
//     → osmium tags-filter (only the tags in tags.ts, a few MB)
//     → osmium export -f geojsonseq  (what `prep --osm` reads)
//
//   npm run extract -- --preset tour-divide
//   npm run extract -- --region us/montana --region us/idaho
//   npm run extract -- --pbf path/to/any.osm.pbf
//
// Needs `osmium` (osmium-tool) on PATH. Behind an HTTPS proxy, run with
// NODE_USE_ENV_PROXY=1 so Node's fetch uses it.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { osmiumFilters } from "./tags.ts";

export const GEOFABRIK_BASE = "https://download.geofabrik.de/north-america";

/** Verified Geofabrik North America regional extracts (paths under north-america/). */
export const PRESETS: Record<string, string[]> = {
  "tour-divide": [
    "canada/alberta",
    "canada/british-columbia",
    "us/montana",
    "us/idaho",
    "us/wyoming",
    "us/colorado",
    "us/new-mexico",
  ],
  "western-us": [
    "canada/british-columbia",
    "canada/alberta",
    "us/washington",
    "us/oregon",
    "us/california",
    "us/nevada",
    "us/idaho",
    "us/montana",
    "us/wyoming",
    "us/utah",
    "us/arizona",
    "us/colorado",
    "us/new-mexico",
  ],
  "pacific-coast": [
    "canada/british-columbia",
    "us/washington",
    "us/oregon",
    "us/california",
  ],
  "southwest": [
    "us/utah",
    "us/arizona",
    "us/colorado",
    "us/new-mexico",
  ],
  "colorado-trail": [
    "us/colorado",
  ],
  "midwest-plains": [
    "us/kansas",
    "us/nebraska",
    "us/oklahoma",
    "us/missouri",
    "us/iowa",
    "us/arkansas",
    "us/south-dakota",
    "us/north-dakota",
    "us/minnesota",
  ],
  "east-coast": [
    "us/maine",
    "us/new-hampshire",
    "us/vermont",
    "us/massachusetts",
    "us/rhode-island",
    "us/connecticut",
    "us/new-york",
    "us/new-jersey",
    "us/pennsylvania",
    "us/delaware",
    "us/maryland",
    "us/district-of-columbia",
    "us/virginia",
    "us/north-carolina",
    "us/south-carolina",
    "us/georgia",
    "us/florida",
  ],
  "us-lower-48": [
    "us/alabama",
    "us/arizona",
    "us/arkansas",
    "us/california",
    "us/colorado",
    "us/connecticut",
    "us/delaware",
    "us/district-of-columbia",
    "us/florida",
    "us/georgia",
    "us/idaho",
    "us/illinois",
    "us/indiana",
    "us/iowa",
    "us/kansas",
    "us/kentucky",
    "us/louisiana",
    "us/maine",
    "us/maryland",
    "us/massachusetts",
    "us/michigan",
    "us/minnesota",
    "us/mississippi",
    "us/missouri",
    "us/montana",
    "us/nebraska",
    "us/nevada",
    "us/new-hampshire",
    "us/new-jersey",
    "us/new-mexico",
    "us/new-york",
    "us/north-carolina",
    "us/north-dakota",
    "us/ohio",
    "us/oklahoma",
    "us/oregon",
    "us/pennsylvania",
    "us/rhode-island",
    "us/south-carolina",
    "us/south-dakota",
    "us/tennessee",
    "us/texas",
    "us/utah",
    "us/vermont",
    "us/virginia",
    "us/washington",
    "us/west-virginia",
    "us/wisconsin",
    "us/wyoming",
  ],
  "canada": [
    "canada/alberta",
    "canada/british-columbia",
    "canada/manitoba",
    "canada/new-brunswick",
    "canada/newfoundland-and-labrador",
    "canada/northwest-territories",
    "canada/nova-scotia",
    "canada/nunavut",
    "canada/ontario",
    "canada/prince-edward-island",
    "canada/quebec",
    "canada/saskatchewan",
    "canada/yukon",
  ],
};

export function formatPresets(presets: Record<string, readonly string[]> = PRESETS): string {
  return Object.entries(presets)
    .map(([name, regions]) => `${name} (${regions.length}):\n  ${regions.join(", ")}`)
    .join("\n");
}

const USAGE = `Usage: npm run extract -- [--preset <name>] [--region <path> ...] [--pbf <file> ...] [options]

  --preset <name>     Region set: ${Object.keys(PRESETS).join(", ")}
  --list-presets      Print available presets and their regions, then exit
  --region <path>     Geofabrik path under north-america/, e.g. us/montana; repeatable
  --pbf <file>        Use a local .osm.pbf instead of downloading; repeatable
  --download-dir <d>  Where region .osm.pbf files are kept (default .cache/geofabrik)
  --out-dir <d>       Where .geojsonseq files are written (default .cache/osm)
  --max-age <days>    Re-download a region older than this (default 7)
  --osmium <cmd>      osmium binary (default "osmium")

Then: npm run prep -- --gpx route.gpx --route-id ... --osm .cache/osm/*.geojsonseq
`;

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"] });
    p.on("error", (e) =>
      reject(
        (e as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error(`"${cmd}" not found. Install osmium-tool (apt install osmium-tool, brew install osmium-tool, or conda install -c conda-forge osmium-tool) or pass --osmium`)
          : e,
      ),
    );
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args[0]} exited with ${code}`))));
  });
}

async function md5File(path: string): Promise<string> {
  const h = createHash("md5");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

async function fetchOk(url: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { "User-Agent": "pie-town-prep/0.1 (+https://github.com/dstn-c/pie-town)" } });
  } catch (e) {
    const cause = (e as { cause?: Error }).cause?.message;
    throw new Error(`download failed: ${url}: ${(e as Error).message}${cause ? ` (${cause})` : ""}`);
  }
  if (!res.ok || !res.body) throw new Error(`download failed: ${url}: HTTP ${res.status}`);
  return res;
}

/** Downloads <region>-latest.osm.pbf unless a fresh copy is cached; verifies Geofabrik's .md5 with retries. */
export async function downloadRegion(region: string, dir: string, maxAgeDays: number): Promise<string> {
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(region)) throw new Error(`--region ${region}: expected a path like us/montana`);
  const name = `${region.replace(/\//g, "_")}-latest.osm.pbf`;
  const path = join(dir, name);
  try {
    const s = await stat(path);
    if (Date.now() - s.mtimeMs < maxAgeDays * 86_400_000) {
      console.error(`${region}: using cached ${path}`);
      return path;
    }
  } catch {}
  await mkdir(dir, { recursive: true });
  const url = `${GEOFABRIK_BASE}/${region}-latest.osm.pbf`;
  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const tmp = `${path}.part`;
    try {
      const expected = (await (await fetchOk(`${url}.md5`)).text()).trim().split(/\s+/)[0];
      console.error(`${region}: downloading ${url}${attempt > 1 ? ` (attempt ${attempt}/${maxAttempts})` : ""}`);
      const res = await fetchOk(url);
      const totalBytes = Number(res.headers.get("content-length") ?? 0);
      let downloaded = 0;
      let nextLogAt = 25 * 1024 * 1024;
      const startedAt = Date.now();
      const bodyStream = Readable.fromWeb(res.body as never);
      bodyStream.on("data", (chunk: Buffer) => {
        downloaded += chunk.length;
        if (downloaded >= nextLogAt) {
          const mb = (downloaded / 1e6).toFixed(0);
          const totalStr = totalBytes > 0 ? `/${(totalBytes / 1e6).toFixed(0)} MB` : " MB";
          const rate = (downloaded / 1e6 / Math.max(0.1, (Date.now() - startedAt) / 1000)).toFixed(1);
          console.error(`${region}: ${mb}${totalStr} (${rate} MB/s)`);
          nextLogAt += 25 * 1024 * 1024;
        }
      });
      await pipeline(bodyStream, createWriteStream(tmp));
      const actual = await md5File(tmp);
      if (actual !== expected) {
        await rm(tmp, { force: true });
        throw new Error(`${region}: md5 mismatch (expected ${expected}, got ${actual})`);
      }
      await rename(tmp, path);
      console.error(`${region}: ${((await stat(path)).size / 1e6).toFixed(0)} MB, md5 ok`);
      return path;
    } catch (err) {
      await rm(tmp, { force: true });
      if (attempt >= maxAttempts) throw err;
      const waitSec = attempt * 5;
      console.error(`${region}: download error (${(err as Error).message}), retrying in ${waitSec}s...`);
      await new Promise((r) => setTimeout(r, waitSec * 1000));
    }
  }
  throw new Error(`${region}: download failed after ${maxAttempts} attempts`);
}

/** tags-filter + export one .osm.pbf to <outDir>/<stem>.geojsonseq. */
export async function extractPois(pbf: string, outDir: string, osmium = "osmium"): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const stem = basename(pbf).replace(/(-latest)?\.osm\.pbf$/i, "");
  const filtered = join(outDir, `${stem}.pois.osm.pbf`);
  const out = join(outDir, `${stem}.geojsonseq`);
  // Referenced nodes are kept (no -R) so ways and multipolygons get geometry.
  await run(osmium, ["tags-filter", pbf, ...osmiumFilters(), "-o", filtered, "--overwrite"]);
  await run(osmium, [
    "export", filtered,
    "-f", "geojsonseq",
    "-a", "type,id",
    "-o", out, "--overwrite",
  ]);
  await rm(filtered, { force: true });
  console.error(`${stem}: wrote ${out} (${((await stat(out)).size / 1e6).toFixed(1)} MB)`);
  return out;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      preset: { type: "string" },
      "list-presets": { type: "boolean", default: false },
      region: { type: "string", multiple: true, default: [] },
      pbf: { type: "string", multiple: true, default: [] },
      "download-dir": { type: "string", default: join(".cache", "geofabrik") },
      "out-dir": { type: "string", default: join(".cache", "osm") },
      "max-age": { type: "string", default: "7" },
      "delete-pbf": { type: "boolean", default: false },
      osmium: { type: "string", default: "osmium" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values["list-presets"]) {
    process.stdout.write(`${formatPresets()}\n`);
    return;
  }
  const regions = [...(values.preset ? PRESETS[values.preset] ?? [] : []), ...values.region];
  if (values.preset && !PRESETS[values.preset]) throw new Error(`unknown --preset ${values.preset}`);
  if (values.help || (regions.length === 0 && values.pbf.length === 0)) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 2);
  }
  const maxAge = Number(values["max-age"]);

  const outputs: string[] = [];
  for (const region of regions) {
    const stem = region.replace(/\//g, "_");
    const existingGeo = join(values["out-dir"], `${stem}.geojsonseq`);
    try {
      const s = await stat(existingGeo);
      if (s.size > 0 && Date.now() - s.mtimeMs < maxAge * 86_400_000) {
        console.error(`${region}: using existing ${existingGeo}`);
        outputs.push(existingGeo);
        continue;
      }
    } catch {}
    const pbf = await downloadRegion(region, values["download-dir"], maxAge);
    outputs.push(await extractPois(pbf, values["out-dir"], values.osmium));
    if (values["delete-pbf"]) await rm(pbf, { force: true });
  }
  for (const pbf of values.pbf) outputs.push(await extractPois(pbf, values["out-dir"], values.osmium));

  await writeFile(join(values["out-dir"], "SOURCES.txt"), `${new Date().toISOString()}\n${[...regions, ...values.pbf].join("\n")}\n`);
  console.log(`Done. Use with prep:\n  ${outputs.map((o) => `--osm ${o}`).join(" ")}`);
}

if (process.argv[1]?.endsWith("osm-extract.ts")) {
  main().catch((e) => {
    console.error(`Error: ${(e as Error).message}`);
    process.exit(1);
  });
}
