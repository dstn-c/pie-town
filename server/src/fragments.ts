// Per-stop pieces of a route file (PLAN §6), precomputed so Publish stays cheap.
//
// A fragment is the POI JSON object without the route-specific fields (id with pass suffix,
// routeMile, detourM): `{"name":…,"category":…,…,"open":[…],"openUnknown":[…]}`. Publishing
// a route = for each route_stops row, `{"id":…,"routeMile":…,"detourM":…,` + fragment.slice(1).
import type { Env } from "./env.ts";
import { expand, raceWindow, type HoursWindow } from "./hours.ts";
import type { RouteRow, StopRow } from "./publish.ts";

/** The hours window of a route, or the 0/0 sentinel for a route without race dates. */
export function windowOf(route: Pick<RouteRow, "race_start" | "race_days">): { start: number; end: number; window: HoursWindow | null } {
  if (!route.race_start) return { start: 0, end: 0, window: null };
  const w = raceWindow(route.race_start, route.race_days);
  return { start: w.start, end: w.end, window: w };
}

/** One stop's fragment for a window. `hasHours` tells the caller whether expansion ran (the costly part). */
export function buildFragment(s: StopRow, window: HoursWindow | null): string {
  const poi: Record<string, unknown> = {
    name: s.name, category: s.category, lat: s.lat, lon: s.lon, tz: s.tz,
    hours: s.hours, hoursSource: s.hours ? s.hours_source : null, hoursVerifiedAt: s.hours_verified_at,
    notes: s.notes, ...(s.phone ? { phone: s.phone } : {}), lastStatus: null,
  };
  if (window) {
    poi.open = null;
    poi.openUnknown = null;
    if (s.hours) {
      try {
        const r = expand(s.hours, s, window);
        poi.open = r.open;
        poi.openUnknown = r.openUnknown;
      } catch {
        // Can't be evaluated: the Karoo shows Unknown (open/openUnknown stay null).
      }
    }
  }
  return JSON.stringify(poi);
}

/** Route file entry for one route_stops row from its fragment. Pure string work. */
export function entryFromFragment(poiId: string, routeMile: number, detourM: number, fragment: string): string {
  return `{"id":${JSON.stringify(poiId)},"routeMile":${Math.round(routeMile * 100) / 100},"detourM":${Math.round(detourM)},${fragment.slice(1)}`;
}

/** Recompute one stop's fragments for every window of the routes it is on (after an edit). */
export async function rebuildStopFragments(env: Env, stop: StopRow): Promise<number> {
  const { results: routes } = await env.DB.prepare(
    "SELECT DISTINCT r.race_start, r.race_days FROM routes r JOIN route_stops rs ON rs.route_id = r.id WHERE rs.stop_id = ?",
  ).bind(stop.id).all<Pick<RouteRow, "race_start" | "race_days">>();
  const now = new Date().toISOString();
  const statements = [env.DB.prepare("DELETE FROM stop_fragments WHERE stop_id = ?").bind(stop.id)];
  const seen = new Set<string>();
  for (const r of routes) {
    const w = windowOf(r);
    const key = `${w.start}/${w.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    statements.push(
      env.DB.prepare("INSERT INTO stop_fragments (stop_id, window_start, window_end, json, built_at) VALUES (?, ?, ?, ?, ?)")
        .bind(stop.id, w.start, w.end, buildFragment(stop, w.window), now),
    );
  }
  await env.DB.batch(statements);
  return seen.size;
}

/**
 * Fill in missing fragments for a route, within a CPU budget: at most `hoursBudget` stops with
 * hours (each needs an opening_hours expansion, ~1 ms) and `plainBudget` without.
 * Returns how many are still missing afterwards.
 */
export async function prepareRoute(env: Env, routeId: string, hoursBudget = 5, plainBudget = 300) {
  const route = await env.DB.prepare("SELECT * FROM routes WHERE id = ?").bind(routeId).first<RouteRow>();
  if (!route) throw new Error(`no route ${routeId}`);
  const w = windowOf(route);
  const { results: missing } = await env.DB.prepare(`
    SELECT DISTINCT s.* FROM route_stops rs JOIN stops s ON s.id = rs.stop_id
    LEFT JOIN stop_fragments f ON f.stop_id = s.id AND f.window_start = ? AND f.window_end = ?
    WHERE rs.route_id = ? AND s.closed = 0 AND f.stop_id IS NULL`).bind(w.start, w.end, routeId).all<StopRow>();
  const withHours = missing.filter((s) => s.hours);
  const plain = missing.filter((s) => !s.hours);
  const batch = [...withHours.slice(0, hoursBudget), ...plain.slice(0, plainBudget)];
  const now = new Date().toISOString();
  if (batch.length) {
    await env.DB.batch(batch.map((s) =>
      env.DB.prepare("INSERT OR REPLACE INTO stop_fragments (stop_id, window_start, window_end, json, built_at) VALUES (?, ?, ?, ?, ?)")
        .bind(s.id, w.start, w.end, buildFragment(s, w.window), now)));
  }
  return {
    routeId,
    built: batch.length,
    remaining: missing.length - batch.length,
    remainingWithHours: Math.max(0, withHours.length - hoursBudget),
  };
}
