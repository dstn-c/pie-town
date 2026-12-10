// Route model: full-resolution track with cumulative distance and climbing,
// a segment grid index for snapping, and the simplified chunks used to query
// Overpass.

import type { GpxPoint } from "./gpx.ts";
import { haversineM, M_PER_DEG_LAT, nearestOnSegment, simplifyIndices, type LatLon } from "./geo.ts";

export interface Route {
  points: GpxPoint[];
  /** Cumulative distance in metres at each point. */
  cumDistM: Float64Array;
  /** Cumulative elevation gain in metres at each point (0 where no elevation). */
  cumGainM: Float64Array;
  lengthM: number;
  gainM: number;
}

export function buildRoute(points: GpxPoint[]): Route {
  const n = points.length;
  const cumDistM = new Float64Array(n);
  const cumGainM = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    cumDistM[i] = cumDistM[i - 1] + haversineM(points[i - 1], points[i]);
    const a = points[i - 1].ele;
    const b = points[i].ele;
    cumGainM[i] = cumGainM[i - 1] + (a !== null && b !== null && b > a ? b - a : 0);
  }
  return { points, cumDistM, cumGainM, lengthM: cumDistM[n - 1], gainM: cumGainM[n - 1] };
}

// ---------------------------------------------------------------------------
// Overpass chunks

export interface Chunk {
  startM: number;
  endM: number;
  points: LatLon[];
}

/**
 * Simplifies the route and splits it into consecutive chunks of at most
 * `maxChunkM` along-route metres. Adjacent chunks share their boundary point.
 */
export function overpassChunks(route: Route, toleranceM: number, maxChunkM: number): Chunk[] {
  const idx = simplifyIndices(route.points, toleranceM);
  const cum = route.cumDistM;
  const chunks: Chunk[] = [];
  let s = 0;
  while (s < idx.length - 1) {
    // Always take at least one segment, then extend while within the limit.
    let k = s + 1;
    while (k + 1 < idx.length && cum[idx[k + 1]] - cum[idx[s]] <= maxChunkM) k++;
    const sel = idx.slice(s, k + 1);
    chunks.push({
      startM: cum[sel[0]],
      endM: cum[sel[sel.length - 1]],
      points: sel.map((i) => ({ lat: route.points[i].lat, lon: route.points[i].lon })),
    });
    s = k;
  }
  return chunks;
}

/** The point on the route at `alongM` metres from the start (clamped). */
export function pointAtAlong(route: Route, alongM: number): LatLon {
  const { points, cumDistM } = route;
  if (alongM <= 0) return { lat: points[0].lat, lon: points[0].lon };
  if (alongM >= route.lengthM) return { lat: points.at(-1)!.lat, lon: points.at(-1)!.lon };
  let lo = 0;
  let hi = cumDistM.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumDistM[mid] <= alongM) lo = mid;
    else hi = mid;
  }
  const t = (alongM - cumDistM[lo]) / (cumDistM[hi] - cumDistM[lo]);
  return {
    lat: points[lo].lat + t * (points[hi].lat - points[lo].lat),
    lon: points[lo].lon + t * (points[hi].lon - points[lo].lon),
  };
}

// ---------------------------------------------------------------------------
// Snapping

const CELL_DEG = 0.01;

/** Grid of route segments (segment i = point i → i+1), keyed by lat/lon cell. */
export class SegmentIndex {
  private readonly cells = new Map<string, number[]>();
  private readonly route: Route;

  constructor(route: Route) {
    this.route = route;
    const pts = route.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const i0 = Math.floor(Math.min(a.lat, b.lat) / CELL_DEG);
      const i1 = Math.floor(Math.max(a.lat, b.lat) / CELL_DEG);
      const j0 = Math.floor(Math.min(a.lon, b.lon) / CELL_DEG);
      const j1 = Math.floor(Math.max(a.lon, b.lon) / CELL_DEG);
      for (let r = i0; r <= i1; r++) {
        for (let c = j0; c <= j1; c++) {
          const key = `${r},${c}`;
          let list = this.cells.get(key);
          if (!list) this.cells.set(key, (list = []));
          list.push(i);
        }
      }
    }
  }

  /** Segments with any part possibly within `radiusM` of p. */
  candidates(p: LatLon, radiusM: number): number[] {
    const dLat = radiusM / M_PER_DEG_LAT;
    const dLon = radiusM / (M_PER_DEG_LAT * Math.max(0.01, Math.cos((p.lat * Math.PI) / 180)));
    const i0 = Math.floor((p.lat - dLat) / CELL_DEG);
    const i1 = Math.floor((p.lat + dLat) / CELL_DEG);
    const j0 = Math.floor((p.lon - dLon) / CELL_DEG);
    const j1 = Math.floor((p.lon + dLon) / CELL_DEG);
    const seen = new Set<number>();
    for (let r = i0; r <= i1; r++) {
      for (let c = j0; c <= j1; c++) {
        for (const s of this.cells.get(`${r},${c}`) ?? []) seen.add(s);
      }
    }
    return [...seen];
  }

  /**
   * All passes of the route within `radiusM` of p, each reported at its
   * closest approach, sorted by along-route distance. A pass is a run of
   * consecutive in-corridor segments; runs whose closest approaches are
   * within `passGapM` along the route (e.g. a switchback that briefly leaves
   * the corridor) merge into one pass. Runs are formed within `bandM` of the
   * closest approach (capped at `radiusM`), so a wide search radius doesn't
   * merge an out-and-back into one pass.
   */
  snap(p: LatLon, radiusM: number, passGapM: number, bandM = 1000): Array<{ alongM: number; distM: number }> {
    const { points, cumDistM } = this.route;
    const hits: Array<{ seg: number; alongM: number; distM: number }> = [];
    for (const s of this.candidates(p, radiusM)) {
      const { t, distM } = nearestOnSegment(p, points[s], points[s + 1]);
      if (distM <= radiusM) {
        hits.push({ seg: s, alongM: cumDistM[s] + t * (cumDistM[s + 1] - cumDistM[s]), distM });
      }
    }
    if (hits.length === 0) return [];
    const minDist = Math.min(...hits.map((h) => h.distM));
    const limit = Math.min(radiusM, minDist + bandM);
    const inBand = hits.filter((h) => h.distM <= limit).sort((a, b) => a.seg - b.seg);

    // Runs of consecutive segments → closest approach of each run.
    const runs: Array<{ alongM: number; distM: number }> = [];
    let prevSeg = -2;
    for (const h of inBand) {
      const best = runs[runs.length - 1];
      if (h.seg !== prevSeg + 1) runs.push({ alongM: h.alongM, distM: h.distM });
      else if (h.distM < best.distM) runs[runs.length - 1] = { alongM: h.alongM, distM: h.distM };
      prevSeg = h.seg;
    }

    // Merge runs that are close together along the route.
    const passes: Array<{ alongM: number; distM: number }> = [];
    for (const r of runs) {
      const last = passes[passes.length - 1];
      if (!last || r.alongM - last.alongM > passGapM) passes.push(r);
      else if (r.distM < last.distM) passes[passes.length - 1] = r;
    }
    return passes;
  }
}
