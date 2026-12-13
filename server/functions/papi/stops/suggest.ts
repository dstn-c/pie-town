// POST /papi/stops/suggest?id=<stop id> { hours?, notes?, closed?, source?, comment?, lat?, lon? }
// → { result: "applied" | "pending" } (src/suggest.ts says when a suggestion applies).
import { json, problem, type Env } from "../../../src/env.ts";
import type { StopRow } from "../../../src/publish.ts";
import type { SessionUser } from "../../../src/session.ts";
import { suggest } from "../../../src/suggest.ts";
import { isValidCoord, lookupOsmTileStop, normalizeStopId } from "./lookup.ts";

export const onRequestPost: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  const rawId = new URL(request.url).searchParams.get("id");
  if (!rawId || !rawId.trim()) return problem(400, "id is required");
  const stopId = normalizeStopId(rawId);

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return problem(400, "Body must be JSON");
    body = parsed as Record<string, unknown>;
  } catch {
    return problem(400, "Body must be JSON");
  }

  let stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(stopId).first<StopRow>();
  if (!stop) {
    if (!stopId.startsWith("osm:") || !isValidCoord(body.lat, -90, 90) || !isValidCoord(body.lon, -180, 180)) {
      return problem(404, `No stop ${stopId}`);
    }
    const tileRes = await lookupOsmTileStop(env, request.url, stopId, body.lat, body.lon);
    if (!tileRes.ok) return problem(tileRes.status, tileRes.error);

    const s = tileRes.stop;
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO stops (id, name, category, lat, lon, tz, hours, hours_source, hours_verified_at, notes, phone, closed, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, 'tile')
       ON CONFLICT(id) DO NOTHING`,
    ).bind(
      s.stopId, s.name, s.category, s.lat, s.lon, s.tz,
      s.hours, s.hours ? "osm" : null, s.notes, s.phone, now,
    ).run();

    stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(s.stopId).first<StopRow>();
    if (!stop) return problem(500, "Could not save stop");
  }

  const r = await suggest(env, data.user, stop, body);
  const { status, ...rest } = r;
  return json(rest, { status });
};
