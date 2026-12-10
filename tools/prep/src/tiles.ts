// Map tiles of resupply stops (PLAN §5b phase 2): the regional OSM extracts cut into
// TILE_DEG × TILE_DEG cells (quarter degree: the densest, Vancouver, is ~700 kB), one small JSON file per cell. The website fetches only the
// cells a route passes through and finds the stops in the browser, so adding a route
// needs only a GPX. No I/O here (tiles-cli.ts writes them, browser.ts reads them).

import { classify } from "./classify.ts";
import { M_PER_DEG_LAT, type LatLon } from "./geo.ts";
import type { OsmElement } from "./overpass.ts";
import type { Route, SegmentIndex } from "./route.ts";

export const TILE_FORMAT = 2;
export const TILE_DEG = 0.25;

/** The tags classify.ts and build.ts read; everything else is dropped to keep tiles small. */
export const KEEP_TAGS: readonly string[] = [
  "name", "brand", "amenity", "shop", "tourism", "natural", "fuel:shop", "convenience",
  "drinking_water", "opening_hours", "check_date", "check_date:opening_hours",
  "phone", "contact:phone", "website", "contact:website",
  "operator", "fee", "reservation", "toilets", "capacity", "addr:city", "addr:place",
];

/** `[type, id, lat, lon, tags, tagCount, tz]`: type n/w/r; tagCount = tags on the OSM element
 *  before trimming (build.ts uses it to pick the best of a duplicate pair); tz = IANA zone,
 *  looked up once when the tiles are built so the browser and the server agree on it. */
export type TileRecord = [string, number, number, number, Record<string, string>, number, string];

export interface TileIndex {
  format: number;
  tileDeg: number;
  builtAt: string;
  sources: string[];
  /** Covered cells → stop count (0 = covered, nothing there, no file). Absent = not covered. */
  cells: Record<string, number>;
}

export function cellOf(lat: number, lon: number): string {
  return `${Math.floor(lat / TILE_DEG)}_${Math.floor(lon / TILE_DEG)}`;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** An element worth keeping (it classifies as a resupply stop), trimmed for a tile. */
export function toRecord(el: OsmElement, tzLookup: (lat: number, lon: number) => string): TileRecord | null {
  const tags = el.tags ?? {};
  if (classify(tags).length === 0) return null;
  const pos = el.center ?? (el.lat !== undefined && el.lon !== undefined ? { lat: el.lat, lon: el.lon } : null);
  if (!pos) return null;
  const kept: Record<string, string> = {};
  for (const k of KEEP_TAGS) if (tags[k] !== undefined) kept[k] = tags[k];
  const lat = round6(pos.lat), lon = round6(pos.lon);
  return [el.type[0], el.id, lat, lon, kept, Object.keys(tags).length, tzLookup(lat, lon)];
}

const TYPES: Record<string, OsmElement["type"]> = { n: "node", w: "way", r: "relation" };

export function fromRecord(r: TileRecord): OsmElement {
  const [t, id, lat, lon, kept, count] = r;
  const tags = { ...kept };
  // Pad to the original tag count so duplicate-picking matches the full data.
  for (let i = Object.keys(tags).length; i < count; i++) tags[`_${i}`] = "";
  const type = TYPES[t];
  if (!type) throw new Error(`bad tile record type ${t}`);
  return type === "node" ? { type, id, lat, lon, tags } : { type, id, center: { lat, lon }, tags };
}

/** Time zone per position, from the records just loaded (key: `lat,lon`). */
export function tzFromRecords(records: Iterable<TileRecord>): (lat: number, lon: number) => string {
  const m = new Map<string, string>();
  for (const r of records) m.set(`${r[2]},${r[3]}`, r[6]);
  return (lat, lon) => {
    const tz = m.get(`${lat},${lon}`);
    if (!tz) throw new Error(`no time zone for ${lat},${lon}`);
    return tz;
  };
}

/** Cells within `radiusM` of the route (sampled every ≤ 1 km along each segment). */
export function cellsNearRoute(route: Route, radiusM: number): string[] {
  const out = new Set<string>();
  const pts = route.points;
  const addAround = (p: LatLon) => {
    const dLat = radiusM / M_PER_DEG_LAT;
    const dLon = radiusM / (M_PER_DEG_LAT * Math.max(0.01, Math.cos((p.lat * Math.PI) / 180)));
    const i0 = Math.floor((p.lat - dLat) / TILE_DEG), i1 = Math.floor((p.lat + dLat) / TILE_DEG);
    const j0 = Math.floor((p.lon - dLon) / TILE_DEG), j1 = Math.floor((p.lon + dLon) / TILE_DEG);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.add(`${i}_${j}`);
  };
  addAround(pts[0]);
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k], b = pts[k + 1];
    const steps = Math.max(1, Math.ceil((route.cumDistM[k + 1] - route.cumDistM[k]) / 1000));
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      addAround({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
    }
  }
  return [...out].sort();
}

/** True if p is within radiusM of any part of the route. */
export function nearRoute(index: SegmentIndex, p: LatLon, radiusM: number): boolean {
  if (index.candidates(p, radiusM).length === 0) return false; // fast reject: no route cell nearby
  return index.snap(p, radiusM, 0).length > 0;
}

/** Cells covering a bounding box, for marking a region's area as covered. */
export function cellsInBox(minLat: number, minLon: number, maxLat: number, maxLon: number): string[] {
  const out: string[] = [];
  for (let i = Math.floor(minLat / TILE_DEG); i <= Math.floor(maxLat / TILE_DEG); i++) {
    for (let j = Math.floor(minLon / TILE_DEG); j <= Math.floor(maxLon / TILE_DEG); j++) out.push(`${i}_${j}`);
  }
  return out;
}
