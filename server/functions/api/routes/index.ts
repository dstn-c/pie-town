import { json, problem, type Env } from "../../../src/env.ts";
import { RESERVED_IDS, ROUTE_ID, TRACK_MAX_BYTES } from "../../../src/imports.ts";

/** GET /api/routes: routes with stop counts and publish state. */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const { results } = await env.DB.prepare(`
    SELECT r.*,
      (SELECT COUNT(DISTINCT rs.stop_id) FROM route_stops rs WHERE rs.route_id = r.id) AS stops,
      (SELECT COUNT(DISTINCT rs.stop_id) FROM route_stops rs JOIN stops s ON s.id = rs.stop_id
         WHERE rs.route_id = r.id AND s.hours IS NULL AND s.closed = 0 AND s.category != 'water') AS missing_hours,
      (SELECT generated_at FROM route_versions v WHERE v.route_id = r.id ORDER BY version DESC LIMIT 1) AS published_at
    FROM routes r ORDER BY r.id`).all();
  return json({ routes: results });
};

/**
 * POST /api/routes: add a route (or, with replace: true, start re-importing one).
 * Body: { id, name, raceStart?, raceDays?, track?, lengthMi?, replace? }. Clears the route's
 * stop list; then send the stops with POST /api/routes/:id/import, then publish.
 */
export const onRequestPost: PagesFunction<Env, any, { user: string }> = async ({ env, request, data }) => {
  let b: any;
  try {
    b = await request.json();
  } catch {
    return problem(400, "Body must be JSON");
  }
  const id = String(b?.id ?? "");
  if (!ROUTE_ID.test(id) || RESERVED_IDS.has(id)) return problem(400, "Route id: 2–64 lowercase letters, digits and dashes (not a reserved word)");
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 120) return problem(400, "Name is required (up to 120 characters)");
  const raceStart = b.raceStart ? String(b.raceStart) : null;
  if (raceStart && !/^\d{4}-\d{2}-\d{2}$/.test(raceStart)) return problem(400, "Start date must be YYYY-MM-DD");
  const raceDays = b.raceDays === undefined || b.raceDays === null ? 45 : Number(b.raceDays);
  if (!Number.isInteger(raceDays) || raceDays < 1 || raceDays > 120) return problem(400, "Days must be 1–120");
  let track: string | null = null;
  if (b.track !== undefined && b.track !== null) {
    if (!Array.isArray(b.track) || b.track.length < 2 || !b.track.every((p: unknown) => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "number" && Number.isFinite(x)))) {
      return problem(400, "track must be [[lat, lon], ...]");
    }
    track = JSON.stringify(b.track);
    if (track.length > TRACK_MAX_BYTES) return problem(400, "track is too long; simplify it");
  }
  const lengthMi = typeof b.lengthMi === "number" && Number.isFinite(b.lengthMi) ? Math.round(b.lengthMi * 10) / 10 : null;

  const existing = await env.DB.prepare("SELECT id FROM routes WHERE id = ?").bind(id).first();
  if (existing && b.replace !== true) return json({ error: `A route called ${id} already exists`, exists: true }, { status: 409 });
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO routes (id, name, race_start, race_days, current_version, changed_since, track, length_mi, created_by, created_at)
       VALUES (?1, ?2, ?3, ?4, 0, 1, ?5, ?6, ?7, ?8)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, race_start = excluded.race_start, race_days = excluded.race_days,
         changed_since = 1, track = COALESCE(excluded.track, routes.track), length_mi = COALESCE(excluded.length_mi, routes.length_mi)`,
    ).bind(id, name, raceStart, raceDays, track, lengthMi, data.user, now),
    env.DB.prepare("DELETE FROM route_stops WHERE route_id = ?").bind(id),
  ]);
  return json({ ok: true, id, replaced: !!existing });
};
