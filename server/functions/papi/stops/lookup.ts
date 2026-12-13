// GET /papi/stops/lookup?id=<stopId>&lat=&lon=
// Looks up a stop in D1 `stops` (plus the rider's pending suggestion), or falls back to the
// stop map tile for `osm:*` stops not yet in D1, returning phone/website/town tags when present.
import { json, problem, type Env } from "../../../src/env.ts";
import type { ImportStop } from "../../../src/imports.ts";
import type { StopRow } from "../../../src/publish.ts";
import type { SessionUser } from "../../../src/session.ts";
import { getTileText, hasTileSource, type TileEnv } from "../../../src/tiles.ts";
import { CELL, cellOf, indexTile, stopFromTile } from "../../../src/verify.ts";

const OSM_ID = /^osm:(node|way|relation)\/(\d{1,15})(?:#(food|water|lodging|bike))?(#p[2-9])?$/;

export interface TileExtras {
  phone: string | null;
  website: string | null;
  town: string | null;
}

export type TileLookupResult =
  | { ok: true; stop: ImportStop; extras: TileExtras }
  | { ok: false; status: 400 | 404; error: string };

const nonEmpty = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function normalizeStopId(rawId: string): string {
  return rawId.trim().replace(/#p\d+$/, "");
}

export function isValidCoord(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

export function isValidLatLon(lat: unknown, lon: unknown): boolean {
  return isValidCoord(lat, -90, 90) && isValidCoord(lon, -180, 180);
}

export function parseQueryCoords(latRaw: string | null, lonRaw: string | null): { lat: number; lon: number } | null | "invalid" {
  const hasLat = latRaw !== null && latRaw.trim() !== "";
  const hasLon = lonRaw !== null && lonRaw.trim() !== "";
  if (!hasLat && !hasLon) return null;
  if (!hasLat || !hasLon) return "invalid";
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  return isValidLatLon(lat, lon) ? { lat, lon } : "invalid";
}

export function tileExtrasForId(tile: ReturnType<typeof indexTile>, id: string): TileExtras {
  const m = OSM_ID.exec(id);
  if (!m) return { phone: null, website: null, town: null };
  const rec = tile.get(`${m[1][0]}/${m[2]}`);
  if (!rec) return { phone: null, website: null, town: null };
  const tags = rec[4] ?? {};
  return {
    phone: nonEmpty(tags.phone) ?? nonEmpty(tags["contact:phone"]),
    website: nonEmpty(tags.website) ?? nonEmpty(tags["contact:website"]),
    town: nonEmpty(tags["addr:city"]) ?? nonEmpty(tags["addr:place"]),
  };
}

export async function lookupOsmTileStop(
  env: TileEnv,
  requestUrl: string,
  id: string,
  lat: number,
  lon: number,
): Promise<TileLookupResult> {
  const cell = cellOf(lat, lon);
  if (!CELL.test(cell)) return { ok: false, status: 400, error: "Invalid coordinates" };
  if (!hasTileSource(env)) return { ok: false, status: 404, error: `No stop ${id}` };
  const tileText = await getTileText(env, `${cell}.json`, requestUrl);
  if (tileText === null) return { ok: false, status: 404, error: `No stop ${id} (no stop map at ${cell})` };
  let tile: ReturnType<typeof indexTile>;
  try {
    tile = indexTile(tileText);
  } catch {
    return { ok: false, status: 404, error: `No stop ${id}` };
  }
  const verified = stopFromTile(tile, cell, { id, routeMile: 0, detourM: 0 });
  if (typeof verified === "string") {
    const status = verified.includes("not in the stop map") ? 404 : 400;
    return { ok: false, status, error: verified };
  }
  return { ok: true, stop: verified, extras: tileExtrasForId(tile, verified.stopId) };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const onRequestGet: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  const params = new URL(request.url).searchParams;
  const rawId = params.get("id");
  if (!rawId || !rawId.trim()) return problem(400, "id is required");
  const stopId = normalizeStopId(rawId);
  const coords = parseQueryCoords(params.get("lat"), params.get("lon"));

  const [stop, pendingRow] = await Promise.all([
    env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(stopId).first<StopRow>(),
    env.DB.prepare(
      "SELECT id, fields, comment, created_at FROM suggestions WHERE stop_id = ? AND user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1",
    ).bind(stopId, data.user.id).first<{ id: number; fields: string; comment: string | null; created_at: string }>(),
  ]);

  const pending = pendingRow
    ? { id: pendingRow.id, fields: safeJson(pendingRow.fields), comment: pendingRow.comment, created_at: pendingRow.created_at }
    : null;

  if (stop) {
    let extras: TileExtras = { phone: null, website: null, town: null };
    if (stop.id.startsWith("osm:") && hasTileSource(env)) {
      const lat = isValidLatLon(stop.lat, stop.lon) ? stop.lat : coords && coords !== "invalid" ? coords.lat : null;
      const lon = isValidLatLon(stop.lat, stop.lon) ? stop.lon : coords && coords !== "invalid" ? coords.lon : null;
      if (lat !== null && lon !== null) {
        try {
          const tileRes = await lookupOsmTileStop(env, request.url, stop.id, lat, lon);
          if (tileRes.ok) extras = tileRes.extras;
          else if (coords && coords !== "invalid" && (coords.lat !== lat || coords.lon !== lon)) {
            const fallback = await lookupOsmTileStop(env, request.url, stop.id, coords.lat, coords.lon);
            if (fallback.ok) extras = fallback.extras;
          }
        } catch {
          // Tile enrichment is optional when the stop is already in D1.
        }
      }
    }
    return json({ stop, inDb: true, pending, ...extras, phone: stop.phone ?? extras.phone });
  }

  if (coords === "invalid") return problem(400, "lat and lon must be valid coordinates");
  if (!stopId.startsWith("osm:") || !coords) return problem(404, `No stop ${stopId}`);

  const tileRes = await lookupOsmTileStop(env, request.url, stopId, coords.lat, coords.lon);
  if (!tileRes.ok) return problem(tileRes.status, tileRes.error);

  const s = tileRes.stop;
  const virtualStop = {
    id: s.stopId,
    name: s.name,
    category: s.category,
    lat: s.lat,
    lon: s.lon,
    tz: s.tz,
    hours: s.hours,
    hours_source: s.hours ? "osm" : null,
    hours_verified_at: null,
    notes: s.notes,
    phone: s.phone ?? tileRes.extras.phone,
    closed: 0,
    updated_at: null,
    updated_by: null,
  };
  return json({ stop: virtualStop, inDb: false, pending, ...tileRes.extras });
};
