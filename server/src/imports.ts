// Adding a route from the website (PLAN §5b phase 2): the browser finds the stops from a
// GPX and the map tiles, then sends the route and its stops here in chunks.

export const ROUTE_ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
/** Top-level paths a route id would shadow (route files live at /<routeId>/...). */
export const RESERVED_IDS = new Set(["admin", "api", "tiles", "catalog", "cdn-cgi", "assets", "static", "index", "404"]);
export const IMPORT_CHUNK = 300;
export const TRACK_MAX_BYTES = 95_000;
const CATEGORIES = new Set(["food", "water", "lodging", "bike"]);

export interface ImportStop {
  poiId: string;
  stopId: string;
  name: string;
  category: string;
  lat: number;
  lon: number;
  tz: string;
  hours: string | null;
  notes: string | null;
  routeMile: number;
  detourM: number;
}

/** Validates one route-file POI from the browser; returns the row to store or an error. */
export function importStop(p: any): ImportStop | string {
  if (!p || typeof p !== "object") return "not an object";
  const id = p.id;
  if (typeof id !== "string" || !/^(osm:(node|way|relation)\/\d+|gpx:[\w.-]{1,80})(#[a-z]+)?(#p\d+)?$/.test(id)) return `bad id ${String(id).slice(0, 60)}`;
  if (!CATEGORIES.has(p.category)) return `${id}: bad category`;
  const num = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  if (!num(p.lat, -90, 90) || !num(p.lon, -180, 180)) return `${id}: bad position`;
  if (!num(p.routeMile, 0, 20_000) || !num(p.detourM ?? 0, 0, 50_000)) return `${id}: bad route mile or detour`;
  if (typeof p.name !== "string" || !p.name.trim() || p.name.length > 200) return `${id}: bad name`;
  if (typeof p.tz !== "string" || !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(p.tz)) return `${id}: bad time zone`;
  const optStr = (v: unknown, max: number) => (v === null || v === undefined ? null : typeof v === "string" && v.length <= max ? v.trim() || null : undefined);
  const hours = optStr(p.hours, 500);
  const notes = optStr(p.notes, 1000);
  if (hours === undefined || notes === undefined) return `${id}: bad hours or notes`;
  return {
    poiId: id,
    stopId: id.replace(/#p\d+$/, ""),
    name: p.name.trim(),
    category: p.category,
    lat: p.lat,
    lon: p.lon,
    tz: p.tz,
    hours,
    notes,
    routeMile: p.routeMile,
    detourM: p.detourM ?? 0,
  };
}

/** New stops are added; stops already in the store keep their edits (shared across routes). */
export const INSERT_STOPS_SQL = `
INSERT INTO stops (id, name, category, lat, lon, tz, hours, hours_source, hours_verified_at, notes, closed, updated_at, updated_by)
SELECT json_extract(value, '$.stopId'), json_extract(value, '$.name'), json_extract(value, '$.category'),
       json_extract(value, '$.lat'), json_extract(value, '$.lon'), json_extract(value, '$.tz'),
       json_extract(value, '$.hours'), CASE WHEN json_extract(value, '$.hours') IS NULL THEN NULL ELSE 'osm' END, NULL,
       json_extract(value, '$.notes'), 0, ?2, ?3
FROM json_each(?1) WHERE true
ON CONFLICT(id) DO NOTHING`;

export const INSERT_ROUTE_STOPS_SQL = `
INSERT OR REPLACE INTO route_stops (route_id, poi_id, stop_id, route_mile, detour_m)
SELECT ?2, json_extract(value, '$.poiId'), json_extract(value, '$.stopId'), json_extract(value, '$.routeMile'), json_extract(value, '$.detourM')
FROM json_each(?1)`;
