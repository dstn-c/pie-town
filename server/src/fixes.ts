// Riders' fixes for the Karoo (PLAN §5c step 2, first part). The Karoo builds stops on the device
// from the OpenStreetMap stop map; this adds what people changed on the website: stops edited
// (hours, name, notes, closed, position) and stops that aren't in OpenStreetMap (gpx:…, rider-added).
// Keyed by stop id, same as the Karoo's POI ids without the #pN pass suffix.

export const TILE_DEG = 0.25;
export const MAX_CELLS = 800;
const CELL = /^-?\d{1,4}_-?\d{1,4}$/;

/** Parses "162_-421,163_-421" into cell ids; null if malformed or too many. */
export function parseCells(param: string | null): string[] | null {
  if (!param) return null;
  const cells = [...new Set(param.split(",").map((c) => c.trim()).filter(Boolean))];
  if (cells.length === 0 || cells.length > MAX_CELLS || !cells.every((c) => CELL.test(c))) return null;
  return cells;
}

export function cellOf(lat: number, lon: number): string {
  return `${Math.floor(lat / TILE_DEG)}_${Math.floor(lon / TILE_DEG)}`;
}

/** Bounding box around all [cells]: [minLat, maxLat, minLon, maxLon]. */
export function bboxOf(cells: string[]): [number, number, number, number] {
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (const cell of cells) {
    const [i, j] = cell.split("_").map(Number);
    a = Math.min(a, i * TILE_DEG); b = Math.max(b, (i + 1) * TILE_DEG);
    c = Math.min(c, j * TILE_DEG); d = Math.max(d, (j + 1) * TILE_DEG);
  }
  return [a, b, c, d];
}

/** Stops people changed, or that aren't from OpenStreetMap. One indexed scan of the changes table. */
export const FIXES_SQL = `
SELECT id, name, category, lat, lon, tz, hours, hours_source, hours_verified_at, notes, phone, closed, updated_at
FROM stops s
WHERE lat >= ?1 AND lat < ?2 AND lon >= ?3 AND lon < ?4
  AND (id NOT LIKE 'osm:%' OR EXISTS (SELECT 1 FROM changes c WHERE c.stop_id = s.id))`;

export interface FixRow {
  id: string; name: string; category: string; lat: number; lon: number; tz: string;
  hours: string | null; hours_source: string | null; hours_verified_at: string | null;
  notes: string | null; phone: string | null; closed: number; updated_at: string;
}

/** The compact form the Karoo reads. */
export function fixJson(r: FixRow) {
  return {
    id: r.id, name: r.name, category: r.category, lat: r.lat, lon: r.lon, tz: r.tz,
    hours: r.hours, hoursSource: r.hours_source, hoursVerifiedAt: r.hours_verified_at,
    notes: r.notes, phone: r.phone, closed: r.closed === 1, updatedAt: r.updated_at,
  };
}
