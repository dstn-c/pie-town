// Regions for the Karoo's "download before a trip" screen (PLAN §5c step 4).
// Run by tiles-upload.bat (or update.bat --with-tiles).
// Writes .tiles/v2/regions.json: one entry per state/province the stop map covers, with
// the squares that have stops inside its bounding box (a little extra near borders is fine:
// it's a download set) and their total size.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Bounding boxes [south, north, west, east], generous by a few km.
// Keys match Geofabrik's north-america/<key> extract paths.
export const REGIONS = {
  // Canada (13 provinces and territories)
  "canada/alberta": ["Alberta", [48.95, 60.05, -120.05, -109.95]],
  "canada/british-columbia": ["British Columbia", [48.25, 60.05, -139.1, -114.0]],
  "canada/manitoba": ["Manitoba", [48.95, 60.05, -102.05, -88.95]],
  "canada/new-brunswick": ["New Brunswick", [44.55, 48.1, -69.1, -63.75]],
  "canada/newfoundland-and-labrador": ["Newfoundland and Labrador", [46.55, 60.45, -67.85, -52.55]],
  "canada/northwest-territories": ["Northwest Territories", [59.95, 78.8, -136.5, -101.95]],
  "canada/nova-scotia": ["Nova Scotia", [43.35, 47.1, -66.45, -59.65]],
  "canada/nunavut": ["Nunavut", [51.6, 83.2, -121.0, -61.0]],
  "canada/ontario": ["Ontario", [41.65, 56.9, -95.2, -74.3]],
  "canada/prince-edward-island": ["Prince Edward Island", [45.9, 47.1, -64.45, -61.95]],
  "canada/quebec": ["Quebec", [44.95, 62.65, -79.8, -57.05]],
  "canada/saskatchewan": ["Saskatchewan", [48.95, 60.05, -110.05, -101.3]],
  "canada/yukon": ["Yukon", [59.95, 69.7, -141.05, -123.75]],

  // United States (50 states + District of Columbia)
  "us/alabama": ["Alabama", [30.15, 35.05, -88.55, -84.85]],
  "us/alaska": ["Alaska", [51.15, 71.45, -179.95, -129.95]],
  "us/arizona": ["Arizona", [31.28, 37.05, -114.85, -109.0]],
  "us/arkansas": ["Arkansas", [32.95, 36.55, -94.65, -89.6]],
  "us/california": ["California", [32.48, 42.05, -124.5, -114.08]],
  "us/colorado": ["Colorado", [36.95, 41.05, -109.1, -102.0]],
  "us/connecticut": ["Connecticut", [40.95, 42.1, -73.78, -71.75]],
  "us/delaware": ["Delaware", [38.4, 39.88, -75.82, -75.0]],
  "us/district-of-columbia": ["District of Columbia", [38.75, 39.04, -77.16, -76.87]],
  "us/florida": ["Florida", [24.45, 31.05, -87.68, -79.98]],
  "us/georgia": ["Georgia", [30.3, 35.05, -85.65, -80.8]],
  "us/hawaii": ["Hawaii", [18.85, 22.3, -160.3, -154.75]],
  "us/idaho": ["Idaho", [41.95, 49.05, -117.3, -111.0]],
  "us/illinois": ["Illinois", [36.92, 42.55, -91.55, -87.45]],
  "us/indiana": ["Indiana", [37.72, 41.8, -88.15, -84.75]],
  "us/iowa": ["Iowa", [40.32, 43.55, -96.68, -90.1]],
  "us/kansas": ["Kansas", [36.95, 40.05, -102.1, -94.55]],
  "us/kentucky": ["Kentucky", [36.45, 39.2, -89.62, -81.92]],
  "us/louisiana": ["Louisiana", [28.88, 33.05, -94.1, -88.78]],
  "us/maine": ["Maine", [42.95, 47.5, -71.15, -66.9]],
  "us/maryland": ["Maryland", [37.88, 39.76, -79.54, -75.0]],
  "us/massachusetts": ["Massachusetts", [41.2, 42.92, -73.55, -69.88]],
  "us/michigan": ["Michigan", [41.65, 48.3, -90.48, -82.38]],
  "us/minnesota": ["Minnesota", [43.45, 49.42, -97.28, -89.45]],
  "us/mississippi": ["Mississippi", [30.12, 35.05, -91.7, -88.05]],
  "us/missouri": ["Missouri", [35.95, 40.65, -95.82, -89.05]],
  "us/montana": ["Montana", [44.3, 49.05, -116.1, -104.0]],
  "us/nebraska": ["Nebraska", [39.95, 43.05, -104.1, -95.28]],
  "us/nevada": ["Nevada", [34.95, 42.05, -120.05, -114.0]],
  "us/new-hampshire": ["New Hampshire", [42.65, 45.35, -72.6, -70.65]],
  "us/new-jersey": ["New Jersey", [38.88, 41.4, -75.6, -73.85]],
  "us/new-mexico": ["New Mexico", [31.3, 37.05, -109.1, -103.0]],
  "us/new-york": ["New York", [40.45, 45.05, -79.8, -71.8]],
  "us/north-carolina": ["North Carolina", [33.8, 36.62, -84.36, -75.4]],
  "us/north-dakota": ["North Dakota", [45.88, 49.05, -104.1, -96.5]],
  "us/ohio": ["Ohio", [38.36, 42.02, -84.86, -80.48]],
  "us/oklahoma": ["Oklahoma", [33.58, 37.05, -103.05, -94.4]],
  "us/oregon": ["Oregon", [41.95, 46.32, -124.62, -116.42]],
  "us/pennsylvania": ["Pennsylvania", [39.68, 42.32, -80.56, -74.65]],
  "us/rhode-island": ["Rhode Island", [41.1, 42.06, -71.92, -71.08]],
  "us/south-carolina": ["South Carolina", [32.0, 35.25, -83.4, -78.5]],
  "us/south-dakota": ["South Dakota", [42.44, 45.98, -104.1, -96.4]],
  "us/tennessee": ["Tennessee", [34.94, 36.72, -90.35, -81.6]],
  "us/texas": ["Texas", [25.8, 36.55, -106.7, -93.45]],
  "us/utah": ["Utah", [36.95, 42.05, -114.1, -109.0]],
  "us/vermont": ["Vermont", [42.68, 45.05, -73.48, -71.42]],
  "us/virginia": ["Virginia", [36.5, 39.5, -83.72, -75.2]],
  "us/washington": ["Washington", [45.5, 49.05, -124.8, -116.88]],
  "us/west-virginia": ["West Virginia", [37.16, 40.68, -82.68, -77.68]],
  "us/wisconsin": ["Wisconsin", [42.45, 47.12, -92.92, -86.2]],
  "us/wyoming": ["Wyoming", [40.95, 45.05, -111.1, -104.0]],
};

const D = 0.25;
const PRIMARY_DIR = new URL("../.tiles/v2/", import.meta.url);
const LEGACY_DIR = new URL("../public/tiles/v2/", import.meta.url);
const DEFAULT_DIR = existsSync(new URL("squares.txt", PRIMARY_DIR)) || !existsSync(new URL("squares.txt", LEGACY_DIR))
  ? PRIMARY_DIR
  : LEGACY_DIR;

function toDirUrl(dir) {
  if (dir instanceof URL) return dir.href.endsWith("/") ? dir : new URL(`${dir.href}/`);
  const href = pathToFileURL(resolve(dir)).href;
  return new URL(href.endsWith("/") ? href : `${href}/`);
}

export function buildRegions(tilesDir = DEFAULT_DIR) {
  const dir = toDirUrl(tilesDir);
  const list = new URL("squares.txt", dir);
  if (!existsSync(list)) return null;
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
  const output = { builtAt, regions };
  writeFileSync(new URL("regions.json", dir), JSON.stringify(output));
  return output;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const result = buildRegions();
  if (result) {
    console.log(`regions: ${result.regions.map((r) => `${r.name} ${r.squares.length} squares ${(r.bytes / 1e6).toFixed(1)} MB`).join(", ")}`);
  }
}
