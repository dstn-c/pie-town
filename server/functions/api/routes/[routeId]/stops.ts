import { json, problem, type Env } from "../../../../src/env.ts";

/** GET /api/routes/:routeId/stops: every stop on the route (all passes), by route mile. */
export const onRequestGet: PagesFunction<Env> = async ({ env, params }) => {
  const routeId = String(params.routeId);
  const route = await env.DB.prepare("SELECT * FROM routes WHERE id = ?").bind(routeId).first();
  if (!route) return problem(404, `No route ${routeId}`);
  const { results } = await env.DB.prepare(`
    SELECT s.*, rs.poi_id, rs.route_mile, rs.detour_m FROM route_stops rs JOIN stops s ON s.id = rs.stop_id
    WHERE rs.route_id = ? ORDER BY rs.route_mile, rs.poi_id`).bind(routeId).all();
  return json({ route, stops: results });
};
