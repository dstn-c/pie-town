import { json, type Env } from "../../../src/env.ts";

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
