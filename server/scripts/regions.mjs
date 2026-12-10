// Regions for the Karoo's "download before a trip" screen (PLAN §5c step 4). Run by update.bat.
// Writes public/tiles/v2/regions.json: one entry per state/province the stop map covers, with
// the squares that have stops inside its bounding box (a little extra near borders is fine:
// it's a download set) and their total size.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

// Bounding boxes [south, north, west, east], generous by a few km.
const REGIONS = {
  "canada/alberta": ["Alberta", [48.95, 60.05, -120.05, -109.95]],
  "canada/british-columbia": ["British Columbia", [48.25, 60.05, -139.1, -114.0]],
  "us/montana": ["Montana", [44.3, 49.05, -116.1, -104.0]],
  "us/idaho": ["Idaho", [41.95, 49.05, -117.3, -111.0]],
  "us/wyoming": ["Wyoming", [40.95, 45.05, -111.1, -104.0]],
  "us/colorado": ["Colorado", [36.95, 41.05, -109.1, -102.0]],
  "us/new-mexico": ["New Mexico", [31.3, 37.05, -109.1, -103.0]],
};
const D = 0.25;
const dir = new URL("../public/tiles/v2/", import.meta.url);
const list = new URL("squares.txt", dir);
if (!existsSync(list)) process.exit(0);
const [builtAt, squaresLine = "", hoursLine = ""] = readFileSync(list, "utf8").trim().split("\n");
const parts = new Map(squaresLine.split(",").filter(Boolean).map((s) => [s.split("*")[0], Number(s.split("*")[1] ?? 1)]));
const hours = new Set(hoursLine.split(",").filter(Boolean));
const sources = JSON.parse(readFileSync(new URL("index.json", dir), "utf8")).sources;
const size = (path) => (existsSync(new URL(path, dir)) ? statSync(new URL(path, dir)).size : 0);

const regions = [];
for (const [id, [name, [s, n, w, e]]] of Object.entries(REGIONS)) {
  if (!sources.includes(id)) continue;
  const squares = [...parts.keys()].filter((c) => {
    const [i, j] = c.split("_").map(Number);
    return i * D < n && (i + 1) * D > s && j * D < e && (j + 1) * D > w;
  });
  let bytes = 0;
  for (const c of squares) {
    const p = parts.get(c);
    bytes += p > 1 ? Array.from({ length: p }, (_, k) => size(`parts/${c}.${k + 1}.json`)).reduce((a, b) => a + b, 0) : size(`${c}.json`);
    if (hours.has(c)) bytes += size(`hours/${c}.json`);
  }
  regions.push({ id, name, squares: squares.sort(), bytes });
}
regions.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(new URL("regions.json", dir), JSON.stringify({ builtAt, regions }));
console.log(`regions: ${regions.map((r) => `${r.name} ${r.squares.length} squares ${(r.bytes / 1e6).toFixed(1)} MB`).join(", ")}`);
