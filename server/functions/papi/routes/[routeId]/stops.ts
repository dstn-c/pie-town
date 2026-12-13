// GET /papi/routes/:routeId/stops → a published route's stops (or any of the rider's own),
// with the rider's pending suggestions, for suggesting edits on /my/.
import { json, problem, type Env } from "../../../../src/env.ts";
import type { SessionUser } from "../../../../src/session.ts";

export const onRequestGet: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, params }) => {
  const routeId = String(params.routeId);
  const route = await env.DB.prepare(
    "SELECT id, name, race_start FROM routes WHERE id = ? AND (owner_id = ? OR EXISTS (SELECT 1 FROM route_versions v WHERE v.route_id = routes.id))",
  ).bind(routeId, data.user.id).first();
  if (!route) return problem(404, `No route ${routeId}`);
  const [stops, mine] = await env.DB.batch([
    env.DB.prepare(`
      SELECT s.id, s.name, s.category, s.lat, s.lon, s.tz, s.hours, s.hours_source, s.hours_verified_at, s.notes, s.phone, s.closed, MIN(rs.route_mile) AS route_mile
      FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ? GROUP BY s.id ORDER BY route_mile`).bind(routeId),
    env.DB.prepare(`
      SELECT g.stop_id, g.fields, g.created_at FROM suggestions g JOIN route_stops rs ON rs.stop_id = g.stop_id AND rs.route_id = ?
      WHERE g.user_id = ? AND g.status = 'pending' GROUP BY g.id`).bind(routeId, data.user.id),
  ]);
  return json({ route, stops: stops.results, pending: mine.results });
};
