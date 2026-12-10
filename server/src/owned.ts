import type { Env } from "./env.ts";

/** The route if this rider owns it, else null. */
export async function ownedRoute(env: Env, routeId: string, userId: number) {
  return env.DB.prepare("SELECT id, name FROM routes WHERE id = ? AND owner_id = ?").bind(routeId, userId).first<{ id: string; name: string }>();
}

/** Deletes a route and everything published for it (stops stay: they're shared). */
export function deleteRouteStatements(env: Env, routeId: string): D1PreparedStatement[] {
  return [
    env.DB.prepare("DELETE FROM route_entries WHERE route_id = ?").bind(routeId),
    env.DB.prepare("DELETE FROM route_stops WHERE route_id = ?").bind(routeId),
    env.DB.prepare("DELETE FROM route_versions WHERE route_id = ?").bind(routeId),
    env.DB.prepare("DELETE FROM routes WHERE id = ?").bind(routeId),
  ];
}
