// Automatic GPS-nearby compact plain-text feed for Garmin Connect IQ (Edge 530+ Data Fields).
//
// Wire format v2 (text/plain; charset=utf-8, LF-separated, no trailing newline):
//   Line 1:  v2|nearby|<lat3>|<lon3>
//   Line 2+: <cat>|<lat4>|<lon4>|<name>|<spans>
//
// Designed for Cloudflare Workers Free (< 10 ms CPU) and Edge 530 RAM (< 3 KB payload):
// - Caps stop-map cell fetches at 9 quarter-degree cells (3x3 neighborhood).
// - Merges live D1 rider fixes (overrides, closed removals, non-OSM additions).
// - Expands `opening_hours` over the next 48 hours ONLY for the final <= limit stops.
import { classify } from "./classify.ts";
import type { Env } from "./env.ts";
import { bboxOf, FIXES_SQL, TILE_DEG, type FixRow } from "./fixes.ts";
import {
  categoryCode,
  DEFAULT_MAX_SPANS,
  formatSpans,
  sanitizeName,
  type GarminCategoryCode,
} from "./garmin.ts";
import { expand, isValidZone } from "./hours.ts";
import { getTileText, type TileEnv } from "./tiles.ts";

export type NearbyEnv = TileEnv & Partial<Pick<Env, "DB">>;

export type TileRecord = [string, number, number, number, Record<string, string>, number, string];

export interface NearbyQuery {
  lat: number;
  lon: number;
  hdg: number | null;
  radiusKm: number;
  limit: number;
  categories: ReadonlySet<GarminCategoryCode>;
  nowMin: number;
}

export interface NearbyStop {
  id: string;
  cat: GarminCategoryCode;
  name: string;
  lat: number;
  lon: number;
  tz: string;
  hours: string | null;
  tagCount: number;
  fromFix: boolean;
}

export interface RankedNearbyStop extends NearbyStop {
  distM: number;
  bearingDeg: number;
}

export const DEFAULT_RADIUS_KM = 40;
export const MIN_RADIUS_KM = 1;
export const MAX_RADIUS_KM = 60;

export const DEFAULT_NEARBY_LIMIT = 16;
export const MIN_NEARBY_LIMIT = 1;
export const MAX_NEARBY_LIMIT = 24;

export const MAX_NEARBY_CELLS = 9;
export const HOURS_HORIZON_MIN = 48 * 60; // 2880 min = 48 hours

export const FORWARD_NEAR_M = 2000;
export const FORWARD_HALF_ANGLE_DEG = 105;
export const MIN_FORWARD_STOPS = 4;

export const DEDUPE_DISTANCE_M = 50;

export const BALANCED_FOOD_MAX = 12;
export const BALANCED_WATER_MAX = 6;

export const DEFAULT_NEARBY_CATEGORIES: ReadonlySet<GarminCategoryCode> = new Set(["F", "W"]);

const EARTH_RADIUS_M = 6_371_000;
const M_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const OSM_TYPE_MAP: Record<string, string> = {
  n: "node",
  w: "way",
  r: "relation",
};

function parseFiniteFloat(raw: string | null): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse query parameters for `GET /garmin/nearby`.
 * Returns an error string when required `lat` or `lon` is missing/invalid.
 */
export function parseNearbyQuery(
  params: URLSearchParams,
  defaultNowMin = Math.floor(Date.now() / 60_000),
): { ok: true; query: NearbyQuery } | { ok: false; error: string } {
  const lat = parseFiniteFloat(params.get("lat"));
  if (lat === null || lat < -90 || lat > 90) {
    return { ok: false, error: "Invalid or missing lat (-90..90)" };
  }

  const lon = parseFiniteFloat(params.get("lon"));
  if (lon === null || lon < -180 || lon > 180) {
    return { ok: false, error: "Invalid or missing lon (-180..180)" };
  }

  const rawHdg = parseFiniteFloat(params.get("hdg"));
  const hdg = rawHdg !== null && rawHdg >= 0 && rawHdg <= 360 ? ((rawHdg % 360) + 360) % 360 : null;

  const rawRadius = parseFiniteFloat(params.get("radiusKm"));
  const radiusKm =
    rawRadius !== null
      ? Math.max(MIN_RADIUS_KM, Math.min(MAX_RADIUS_KM, rawRadius))
      : DEFAULT_RADIUS_KM;

  const rawLimit = parseFiniteFloat(params.get("limit"));
  const limit =
    rawLimit !== null
      ? Math.max(MIN_NEARBY_LIMIT, Math.min(MAX_NEARBY_LIMIT, Math.floor(rawLimit)))
      : DEFAULT_NEARBY_LIMIT;

  const rawNow = parseFiniteFloat(params.get("now"));
  const nowMin = rawNow !== null ? Math.floor(rawNow) : defaultNowMin;

  const rawCat = params.get("cat");
  let categories: ReadonlySet<GarminCategoryCode> = DEFAULT_NEARBY_CATEGORIES;
  if (rawCat != null && rawCat.trim() !== "") {
    const set = new Set<GarminCategoryCode>();
    for (const ch of rawCat.toUpperCase()) {
      if (ch === "F" || ch === "W" || ch === "L" || ch === "B") set.add(ch);
    }
    categories = set;
  }

  return {
    ok: true,
    query: { lat, lon, hdg, radiusKm, limit, categories, nowMin },
  };
}

/** Great-circle distance in meters between two WGS84 coordinates. */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a =
    sinLat * sinLat +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

/** Initial compass bearing in degrees [0, 360) from point 1 to point 2 (0=N, 90=E). */
export function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

/** Smallest angular separation in degrees [0, 180] between two compass bearings. */
export function angleDiffDeg(a: number, b: number): number {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

/**
 * Find quarter-degree stop-map cells covering `(lat, lon)` within `radiusKm`,
 * sorted by distance from `(lat, lon)` and capped at `maxCells` (default 9).
 */
export function nearbyCells(
  lat: number,
  lon: number,
  radiusKm: number,
  maxCells = MAX_NEARBY_CELLS,
): string[] {
  const radiusM = radiusKm * 1000;
  const dLat = radiusM / M_PER_DEG_LAT;
  const cosLat = Math.max(0.01, Math.cos(lat * DEG_TO_RAD));
  const dLon = radiusM / (M_PER_DEG_LAT * cosLat);

  const minLat = Math.max(-90, lat - dLat);
  const maxLat = Math.min(90, lat + dLat);
  const minLon = Math.max(-180, lon - dLon);
  const maxLon = Math.min(180, lon + dLon);

  const i0 = Math.floor(minLat / TILE_DEG);
  const i1 = Math.floor(maxLat / TILE_DEG);
  const j0 = Math.floor(minLon / TILE_DEG);
  const j1 = Math.floor(maxLon / TILE_DEG);

  const candidates: Array<{ cell: string; minDistM: number; centerDistM: number }> = [];
  for (let i = i0; i <= i1; i++) {
    const cellMinLat = i * TILE_DEG;
    const cellMaxLat = (i + 1) * TILE_DEG;
    const clampedLat = Math.max(cellMinLat, Math.min(cellMaxLat, lat));
    const centerLat = cellMinLat + TILE_DEG / 2;

    for (let j = j0; j <= j1; j++) {
      const cellMinLon = j * TILE_DEG;
      const cellMaxLon = (j + 1) * TILE_DEG;
      const clampedLon = Math.max(cellMinLon, Math.min(cellMaxLon, lon));
      const minDistM = haversineM(lat, lon, clampedLat, clampedLon);
      if (minDistM > radiusM) continue;

      const centerLon = cellMinLon + TILE_DEG / 2;
      const centerDistM = haversineM(lat, lon, centerLat, centerLon);
      candidates.push({ cell: `${i}_${j}`, minDistM, centerDistM });
    }
  }

  candidates.sort(
    (a, b) => a.minDistM - b.minDistM || a.centerDistM - b.centerDistM || a.cell.localeCompare(b.cell),
  );
  return candidates.slice(0, Math.max(1, maxCells)).map((c) => c.cell);
}

/** Parse OSM tile JSON records into classified `NearbyStop` candidates. */
export function stopsFromTileRecords(
  records: TileRecord[],
  categories: ReadonlySet<GarminCategoryCode>,
): NearbyStop[] {
  const out: NearbyStop[] = [];
  for (const rec of records) {
    if (!Array.isArray(rec) || rec.length < 7) continue;
    const [shortType, osmId, lat, lon, tags, tagCount, tz] = rec;
    const fullType = OSM_TYPE_MAP[shortType];
    if (!fullType || typeof osmId !== "number") continue;
    if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (!tags || typeof tags !== "object") continue;

    const classes = classify(tags);
    if (classes.length === 0) continue;

    const rawHours = typeof tags.opening_hours === "string" ? tags.opening_hours.trim().slice(0, 500) || null : null;
    const zone = typeof tz === "string" ? tz : "";
    const count = typeof tagCount === "number" && Number.isFinite(tagCount) ? tagCount : 0;

    for (const cls of classes) {
      const cat = categoryCode(cls.category);
      if (!cat || !categories.has(cat)) continue;
      const id =
        classes.length > 1
          ? `osm:${fullType}/${osmId}#${cls.category}`
          : `osm:${fullType}/${osmId}`;
      const name = (tags.name ?? tags.brand ?? cls.defaultName).slice(0, 200);
      out.push({
        id,
        cat,
        name,
        lat,
        lon,
        tz: zone,
        hours: rawHours,
        tagCount: count,
        fromFix: false,
      });
    }
  }
  return out;
}

/** Merge D1 rider fixes over OSM stops: closed deletes, edited replaces, non-OSM adds. */
export function mergeStopsWithFixes(
  osmStops: Iterable<NearbyStop>,
  fixes: Iterable<FixRow>,
  categories: ReadonlySet<GarminCategoryCode>,
): NearbyStop[] {
  const byId = new Map<string, NearbyStop>();
  for (const s of osmStops) {
    if (categories.has(s.cat)) byId.set(s.id, s);
  }

  for (const fix of fixes) {
    if (!fix || typeof fix.id !== "string") continue;
    if (fix.closed === 1) {
      byId.delete(fix.id);
      continue;
    }
    const cat = categoryCode(fix.category);
    if (!cat || !categories.has(cat)) {
      byId.delete(fix.id);
      continue;
    }
    if (typeof fix.lat !== "number" || typeof fix.lon !== "number" || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) {
      continue;
    }
    byId.set(fix.id, {
      id: fix.id,
      cat,
      name: typeof fix.name === "string" ? fix.name : "",
      lat: fix.lat,
      lon: fix.lon,
      tz: typeof fix.tz === "string" ? fix.tz : "",
      hours: typeof fix.hours === "string" && fix.hours.trim() !== "" ? fix.hours.trim() : null,
      tagCount: Number.MAX_SAFE_INTEGER,
      fromFix: true,
    });
  }

  return [...byId.values()];
}

function normalizeDedupeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function prefersCandidate(a: RankedNearbyStop, b: RankedNearbyStop): boolean {
  if (a.fromFix !== b.fromFix) return a.fromFix;
  const aHasHours = a.hours !== null;
  const bHasHours = b.hours !== null;
  if (aHasHours !== bHasHours) return aHasHours;
  if (a.tagCount !== b.tagCount) return a.tagCount > b.tagCount;
  if (a.distM !== b.distM) return a.distM < b.distM;
  return a.id.localeCompare(b.id) < 0;
}

/** Dedupe physical stops within 50 m sharing the same category and normalized name. */
export function dedupeNearbyStops(stops: RankedNearbyStop[]): RankedNearbyStop[] {
  const groups = new Map<string, RankedNearbyStop[]>();
  for (const stop of stops) {
    const key = `${stop.cat}|${normalizeDedupeName(stop.name)}`;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, [stop]);
      continue;
    }

    let merged = false;
    for (let i = 0; i < group.length; i++) {
      if (haversineM(stop.lat, stop.lon, group[i].lat, group[i].lon) <= DEDUPE_DISTANCE_M) {
        if (prefersCandidate(stop, group[i])) group[i] = stop;
        merged = true;
        break;
      }
    }
    if (!merged) group.push(stop);
  }

  const out: RankedNearbyStop[] = [];
  for (const group of groups.values()) {
    for (const s of group) out.push(s);
  }
  return out;
}

function compareByDistance(a: RankedNearbyStop, b: RankedNearbyStop): number {
  return a.distM - b.distM || a.id.localeCompare(b.id);
}

/**
 * Filter stops within `radiusKm`, deduplicate, apply optional heading forward-hemisphere filter
 * (with sparse-area fallback), and apply balanced Food + Water selection up to `limit`.
 */
export function selectNearbyStops(
  candidates: Iterable<NearbyStop>,
  query: NearbyQuery,
): RankedNearbyStop[] {
  const radiusM = query.radiusKm * 1000;
  const ranked: RankedNearbyStop[] = [];

  for (const stop of candidates) {
    if (!query.categories.has(stop.cat)) continue;
    const distM = haversineM(query.lat, query.lon, stop.lat, stop.lon);
    if (distM > radiusM) continue;
    const brg = bearingDeg(query.lat, query.lon, stop.lat, stop.lon);
    ranked.push({ ...stop, distM, bearingDeg: brg });
  }

  const deduped = dedupeNearbyStops(ranked);
  deduped.sort(compareByDistance);

  let pool = deduped;
  if (query.hdg !== null) {
    const hdg = query.hdg;
    const forward = deduped.filter(
      (s) => s.distM <= FORWARD_NEAR_M || angleDiffDeg(s.bearingDeg, hdg) <= FORWARD_HALF_ANGLE_DEG,
    );
    if (forward.length >= MIN_FORWARD_STOPS) {
      pool = forward;
    }
  }

  if (query.limit > 1 && query.categories.has("F") && query.categories.has("W")) {
    const foods = pool.filter((s) => s.cat === "F");
    const waters = pool.filter((s) => s.cat === "W");

    const wCap = Math.min(BALANCED_WATER_MAX, Math.floor(query.limit / 2));
    const wTake = Math.min(waters.length, wCap);
    const fCap = Math.min(BALANCED_FOOD_MAX, query.limit - wTake);
    const fTake = Math.min(foods.length, fCap);

    const picked: RankedNearbyStop[] = [];
    const pickedIds = new Set<string>();

    for (const s of foods.slice(0, fTake)) {
      picked.push(s);
      pickedIds.add(s.id);
    }
    for (const s of waters.slice(0, wTake)) {
      picked.push(s);
      pickedIds.add(s.id);
    }

    if (picked.length < query.limit) {
      for (const s of pool) {
        if (picked.length >= query.limit) break;
        if (!pickedIds.has(s.id)) {
          picked.push(s);
          pickedIds.add(s.id);
        }
      }
    }

    picked.sort(compareByDistance);
    return picked;
  }

  return pool.slice(0, query.limit);
}

/** Expand a single stop's `opening_hours` over `[nowMin, nowMin + 2880)` and format for v2 wire format. */
export function expandStopSpans(
  stop: Pick<NearbyStop, "hours" | "lat" | "lon" | "tz">,
  nowMin: number,
  maxSpans = DEFAULT_MAX_SPANS,
): string {
  const hoursWindow: [number, number] = [nowMin, nowMin + HOURS_HORIZON_MIN];
  if (!stop.hours || !stop.tz || !isValidZone(stop.tz)) {
    return formatSpans(null, hoursWindow, nowMin, maxSpans);
  }
  try {
    const res = expand(
      stop.hours,
      { lat: stop.lat, lon: stop.lon, tz: stop.tz },
      { start: hoursWindow[0], end: hoursWindow[1] },
    );
    if (res.open.length > 0) {
      return formatSpans(res.open, hoursWindow, nowMin, maxSpans);
    }
    if (res.openUnknown.length > 0) {
      return formatSpans(null, hoursWindow, nowMin, maxSpans);
    }
    return formatSpans([], hoursWindow, nowMin, maxSpans);
  } catch {
    return formatSpans(null, hoursWindow, nowMin, maxSpans);
  }
}

function fmtCoord(value: number, decimals: number): string {
  const s = value.toFixed(decimals);
  const negZero = `-${(0).toFixed(decimals)}`;
  return s === negZero ? (0).toFixed(decimals) : s;
}

/** Format already-selected stops into the `v2|nearby|...` plain-text response body. */
export function formatNearbyFeed(
  lat: number,
  lon: number,
  stops: ReadonlyArray<NearbyStop>,
  nowMin: number,
): string {
  const lines: string[] = [`v2|nearby|${fmtCoord(lat, 3)}|${fmtCoord(lon, 3)}`];
  for (const stop of stops) {
    const name = sanitizeName(stop.name);
    const spans = expandStopSpans(stop, nowMin);
    lines.push(`${stop.cat}|${fmtCoord(stop.lat, 4)}|${fmtCoord(stop.lon, 4)}|${name}|${spans}`);
  }
  return lines.join("\n");
}

/** Load tiles + D1 fixes for `query` and build the complete `v2|nearby|...` feed. */
export async function buildNearbyFeed(
  env: NearbyEnv,
  requestUrl: string,
  query: NearbyQuery,
): Promise<string> {
  const cells = nearbyCells(query.lat, query.lon, query.radiusKm, MAX_NEARBY_CELLS);

  const tileTextsPromise = Promise.all(
    cells.map((cell) => getTileText(env, `${cell}.json`, requestUrl).catch(() => null)),
  );

  const fixesPromise: Promise<FixRow[]> =
    cells.length > 0 && typeof env.DB?.prepare === "function"
      ? (async () => {
          try {
            const [minLat, maxLat, minLon, maxLon] = bboxOf(cells);
            const res = await env.DB!.prepare(FIXES_SQL)
              .bind(minLat, maxLat, minLon, maxLon)
              .all<FixRow>();
            return Array.isArray(res?.results) ? res.results : [];
          } catch {
            return [];
          }
        })()
      : Promise.resolve([]);

  const [tileTexts, fixes] = await Promise.all([tileTextsPromise, fixesPromise]);

  const osmStops: NearbyStop[] = [];
  for (const text of tileTexts) {
    if (!text) continue;
    let records: unknown;
    try {
      records = JSON.parse(text);
    } catch {
      continue;
    }
    if (!Array.isArray(records)) continue;
    for (const s of stopsFromTileRecords(records as TileRecord[], query.categories)) {
      osmStops.push(s);
    }
  }

  const merged = mergeStopsWithFixes(osmStops, fixes, query.categories);
  const selected = selectNearbyStops(merged, query);
  return formatNearbyFeed(query.lat, query.lon, selected, query.nowMin);
}
