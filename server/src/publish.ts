// Builds a route file (PLAN §6) from the stop store and records it as a new immutable version.
import type { Env } from "./env.ts";
import { expand, raceWindow } from "./hours.ts";

export interface StopRow {
  id: string; name: string; category: string; lat: number; lon: number; tz: string;
  hours: string | null; hours_source: string | null; hours_verified_at: string | null;
  notes: string | null; closed: number; updated_at: string; updated_by: string | null;
}
export interface RouteStopRow extends StopRow { poi_id: string; route_mile: number; detour_m: number }
export interface RouteRow { id: string; name: string | null; race_start: string | null; race_days: number; current_version: number; changed_since: number }

/**
 * Base URL Karoos should check. PUBLIC_BASE_URL wins; otherwise the request's origin, with a
 * Pages deployment prefix stripped ("0e029fd8.pie-town-routes.pages.dev" changes every
 * deploy; "pie-town-routes.pages.dev" doesn't).
 */
export function publicBase(requestUrl: string, configured?: string): string {
  if (configured?.trim()) return configured.trim().replace(/\/+$/, "");
  const u = new URL(requestUrl);
  const host = u.host.replace(/^[0-9a-f]{8}\.([a-z0-9-]+\.pages\.dev)$/, "$1");
  return `${u.protocol}//${host}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The route file body for `route` with these stops (closed stops are left out). Pure: tested without D1. */
export function buildRouteFile(route: RouteRow, stops: RouteStopRow[], version: number, generatedAt: string, updateUrl: string) {
  const window = route.race_start ? raceWindow(route.race_start, route.race_days) : null;
  let expanded = 0;
  const failed: Array<{ id: string; error: string }> = [];
  const pois = stops
    .filter((s) => !s.closed)
    .sort((a, b) => a.route_mile - b.route_mile || a.poi_id.localeCompare(b.poi_id))
    .map((s) => {
      const poi: Record<string, unknown> = {
        id: s.poi_id, name: s.name, category: s.category, lat: s.lat, lon: s.lon,
        routeMile: Math.round(s.route_mile * 100) / 100, detourM: Math.round(s.detour_m), tz: s.tz,
        hours: s.hours, hoursSource: s.hours ? s.hours_source : null, hoursVerifiedAt: s.hours_verified_at,
        notes: s.notes, lastStatus: null,
      };
      if (window) {
        poi.open = null;
        poi.openUnknown = null;
        if (s.hours) {
          try {
            const r = expand(s.hours, s, window);
            poi.open = r.open;
            poi.openUnknown = r.openUnknown;
            expanded++;
          } catch (e) {
            failed.push({ id: s.poi_id, error: String((e as Error)?.message ?? e).split("\n")[0] });
          }
        }
      }
      return poi;
    });
  const data: Record<string, unknown> = { routeId: route.id, version, generatedAt, timezoneStrategy: "per-poi" };
  if (window) data.hoursWindow = [window.start, window.end];
  data.updateUrl = updateUrl;
  data.pois = pois;
  return { body: JSON.stringify(data), poiCount: pois.length, expanded, failed };
}

export async function publishRoute(env: Env, routeId: string, origin: string, by: string) {
  const route = await env.DB.prepare("SELECT * FROM routes WHERE id = ?").bind(routeId).first<RouteRow>();
  if (!route) throw new Error(`no route ${routeId}`);
  const { results } = await env.DB.prepare(
    `SELECT s.*, rs.poi_id, rs.route_mile, rs.detour_m FROM route_stops rs JOIN stops s ON s.id = rs.stop_id WHERE rs.route_id = ?`,
  ).bind(routeId).all<RouteStopRow>();
  const version = route.current_version + 1;
  const generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const built = buildRouteFile(route, results, version, generatedAt, `${origin}/${routeId}/latest.json`);
  const bytes = new TextEncoder().encode(built.body).length;
  const sha256 = await sha256Hex(built.body);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO route_versions (route_id, version, generated_at, body, bytes, sha256, published_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(routeId, version, generatedAt, built.body, bytes, sha256, by),
    // Guard against a concurrent publish: only advance from the version we built on.
    env.DB.prepare("UPDATE routes SET current_version = ?, changed_since = 0 WHERE id = ? AND current_version = ?")
      .bind(version, routeId, route.current_version),
  ]);
  return { routeId, version, bytes, sha256, pois: built.poiCount, expanded: built.expanded, failed: built.failed };
}
