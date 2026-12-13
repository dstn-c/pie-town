// Riders' stops are built here from the stop map, not taken from the browser (PLAN §5b
// phase 3): the browser sends which OSM stops a route passes and where; the server looks
// each one up in its tile and fills in name, category, position, time zone and hours
// itself. So a public import can only ever add real OpenStreetMap stops to the shared store.
import { classify } from "./classify.ts";
import type { ImportStop } from "./imports.ts";

// Must match tools/prep/src/tiles.ts (checked in test/server.test.ts).
export const TILE_FORMAT = 2;
export const TILE_DEG = 0.25;
export const cellOf = (lat: number, lon: number) => `${Math.floor(lat / TILE_DEG)}_${Math.floor(lon / TILE_DEG)}`;
export const CELL = /^-?\d{1,4}_-?\d{1,4}$/;

type TileRecord = [string, number, number, number, Record<string, string>, number, string];
const ID = /^osm:(node|way|relation)\/(\d{1,15})(?:#(food|water|lodging|bike))?(#p[2-9])?$/;

export interface Placement { id: string; routeMile: number; detourM: number }

/** Index of one tile's records by `n/123`. */
export function indexTile(text: string): Map<string, TileRecord> {
  const recs = JSON.parse(text) as TileRecord[];
  if (!Array.isArray(recs)) throw new Error("bad tile");
  const m = new Map<string, TileRecord>();
  for (const r of recs) m.set(`${r[0]}/${r[1]}`, r);
  return m;
}

export function stopFromTile(tile: Map<string, TileRecord>, cell: string, p: Placement): ImportStop | string {
  if (!p || typeof p.id !== "string") return "bad entry";
  const m = ID.exec(p.id);
  if (!m) return `bad id ${p.id.slice(0, 60)}`;
  const num = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  if (!num(p.routeMile, 0, 20_000) || !num(p.detourM, 0, 50_000)) return `${p.id}: bad route mile or detour`;
  const rec = tile.get(`${m[1][0]}/${m[2]}`);
  if (!rec) return `${p.id}: not in the stop map at ${cell}`;
  const [, , lat, lon, tags, , tz] = rec;
  if (cellOf(lat, lon) !== cell) return `${p.id}: belongs to another map area`;
  const classes = classify(tags);
  const cls = m[3] ? classes.find((c) => c.category === m[3]) : classes[0];
  if (!cls || (m[3] ? classes.length < 2 : classes.length !== 1)) return `${p.id}: category doesn't match the stop map`;
  return {
    poiId: p.id,
    stopId: p.id.replace(/#p\d+$/, ""),
    name: (tags.name ?? tags.brand ?? cls.defaultName).slice(0, 200),
    category: cls.category,
    lat,
    lon,
    tz,
    hours: tags.opening_hours?.trim().slice(0, 500) || null,
    notes: cls.note,
    phone: (tags.phone ?? tags["contact:phone"])?.trim().slice(0, 40) || null,
    routeMile: p.routeMile,
    detourM: Math.round(p.detourM),
  };
}
