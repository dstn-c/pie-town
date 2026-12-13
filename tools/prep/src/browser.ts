// Find a route's stops in the browser from a GPX and the map tiles (PLAN §5b phase 2).
// Bundled into server/public/js/match.js by `npm run bundle`. Same pipeline as the CLI
// (build.ts), minus hours checking: the server checks hours when stops are edited, and
// unreadable hours show as Unknown on the Karoo.

import { buildRouteData, type BuildReport } from "./build.ts";
import { M_PER_MILE, simplifyIndices } from "./geo.ts";
import { parseGpx } from "./gpx.ts";
import type { OsmElement } from "./overpass.ts";
import { buildRoute, SegmentIndex } from "./route.ts";
import type { Poi } from "./schema.ts";
import { cellsNearRoute, fromRecord, nearRoute, TILE_FORMAT, tzFromRecords, type TileIndex, type TileRecord } from "./tiles.ts";

export interface MatchOptions {
  routeId: string;
  corridorM?: number;
  index: TileIndex;
  fetchTile: (cell: string) => Promise<TileRecord[]>;
  onProgress?: (done: number, total: number) => void;
}

export interface MatchResult {
  name: string | null;
  points: number;
  lengthMi: number;
  gainM: number;
  /** Cells the route passes that no extract covers: stops there are missing. */
  uncovered: string[];
  tiles: number;
  pois: Poi[];
  report: BuildReport;
  /** Track for the server, simplified to fit TRACK_MAX_BYTES: [[lat, lon], ...]. */
  track: Array<[number, number]>;
}

export async function matchGpx(gpxText: string, opts: MatchOptions): Promise<MatchResult> {
  const corridorM = opts.corridorM ?? 1000;
  const gpx = parseGpx(gpxText);
  const route = buildRoute(gpx.points);
  const index = new SegmentIndex(route);

  if (opts.index.format !== TILE_FORMAT) throw new Error(`Stop map format ${opts.index.format}; this page needs ${TILE_FORMAT} (rebuild the tiles)`);
  const cells = cellsNearRoute(route, corridorM);
  const uncovered = cells.filter((c) => !(c in opts.index.cells));
  const wanted = cells.filter((c) => (opts.index.cells[c] ?? 0) > 0);

  const byKey = new Map<string, OsmElement>();
  const records: TileRecord[] = [];
  let done = 0;
  opts.onProgress?.(0, wanted.length);
  const queue = [...wanted];
  const worker = async () => {
    for (let c = queue.shift(); c !== undefined; c = queue.shift()) {
      for (const rec of await opts.fetchTile(c)) {
        const el = fromRecord(rec);
        const pos = el.center ?? { lat: el.lat!, lon: el.lon! };
        if (nearRoute(index, pos, corridorM)) {
          byKey.set(`${el.type}/${el.id}`, el);
          records.push(rec);
        }
      }
      opts.onProgress?.(++done, wanted.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));

  // Same element order as the CLI's file reading doesn't matter: build.ts sorts by route mile.
  const elements = [...byKey.values()].sort((a, b) => (a.type + a.id < b.type + b.id ? -1 : 1));
  const { data, report, extras } = buildRouteData({
    route,
    elements,
    routeId: opts.routeId,
    version: 0,
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    corridorM,
    tzLookup: tzFromRecords(records),
    checkHours: () => null,
  });

  const pois = data.pois.map((p) => {
    const phone = extras.get(p.id.replace(/#p\d+$/, ""))?.phone?.trim() || null;
    return phone ? { ...p, phone: phone.slice(0, 40) } : p;
  });

  const track = simplifiedTrack(route.points);

  return {
    name: gpx.name ?? null,
    points: gpx.points.length,
    lengthMi: route.lengthM / M_PER_MILE,
    gainM: route.gainM,
    uncovered,
    tiles: wanted.length,
    pois,
    report,
    track,
  };
}

/** Server limit for the stored track (JSON bytes). */
export const TRACK_MAX_BYTES = 90_000;

/** Douglas–Peucker from 10 m, loosened until the JSON fits TRACK_MAX_BYTES. */
export function simplifiedTrack(points: Array<{ lat: number; lon: number }>): Array<[number, number]> {
  for (let tol = 10; ; tol *= 1.5) {
    const t = simplifyIndices(points, tol).map((i): [number, number] => [Math.round(points[i].lat * 1e5) / 1e5, Math.round(points[i].lon * 1e5) / 1e5]);
    if (JSON.stringify(t).length <= TRACK_MAX_BYTES || t.length <= 2) return t;
  }
}

export { cellOf } from "./tiles.ts";
