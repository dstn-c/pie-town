// Builds a route file (PLAN §6) from the stop store and records it as a new immutable version.
import type { Env } from "./env.ts";
import { diffEntries } from "./changes.ts";
import { buildFragment, entryFromFragment, windowOf } from "./fragments.ts";

export interface StopRow {
  id: string; name: string; category: string; lat: number; lon: number; tz: string;
  hours: string | null; hours_source: string | null; hours_verified_at: string | null;
  notes: string | null; phone: string | null; closed: number; updated_at: string; updated_by: string | null;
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

/**
 * The route file body from route_stops rows that each carry their stop's fragment (closed stops
 * already left out by the caller). Pure string work, so it fits Workers Free's CPU limit.
 */
export function routeEntries(rows: Array<{ poi_id: string; route_mile: number; detour_m: number; json: string }>) {
  return [...rows]
    .sort((a, b) => a.route_mile - b.route_mile || a.poi_id.localeCompare(b.poi_id))
    .map((r) => ({ id: r.poi_id, entry: entryFromFragment(r.poi_id, r.route_mile, r.detour_m, r.json) }));
}

export function routeHead(route: RouteRow, version: number, generatedAt: string, updateUrl: string): Record<string, unknown> {
  const w = windowOf(route);
  const head: Record<string, unknown> = { routeId: route.id, version, generatedAt, timezoneStrategy: "per-poi" };
  if (w.window) head.hoursWindow = [w.start, w.end];
  head.updateUrl = updateUrl;
  return head;
}

export function assembleRouteFile(
  route: RouteRow,
  rows: Array<{ poi_id: string; route_mile: number; detour_m: number; json: string }>,
  version: number,
  generatedAt: string,
  updateUrl: string,
): string {
  const entries = routeEntries(rows);
  return JSON.stringify(routeHead(route, version, generatedAt, updateUrl)).slice(0, -1) + `,"pois":[${entries.map((e) => e.entry).join(",")}]}`;
}

/** Whole route file straight from stops (fragments built inline). For tests and small routes. */
export function buildRouteFile(route: RouteRow, stops: RouteStopRow[], version: number, generatedAt: string, updateUrl: string) {
  const w = windowOf(route);
  const open = stops.filter((s) => !s.closed);
  const rows = open.map((s) => ({ poi_id: s.poi_id, route_mile: s.route_mile, detour_m: s.detour_m, json: buildFragment(s, w.window) }));
  const body = assembleRouteFile(route, rows, version, generatedAt, updateUrl);
  return { body, poiCount: rows.length, expanded: open.filter((s) => s.hours).length, failed: [] as Array<{ id: string; error: string }> };
}

/** Thrown when fragments are missing and the admin page should call /prepare first. */
export class NeedsPrepare extends Error {
  readonly remaining: number;
  constructor(remaining: number) {
    super(`${remaining} stops need their hours prepared before publishing`);
    this.remaining = remaining;
  }
}

export async function publishRoute(env: Env, routeId: string, origin: string, by: string) {
  const route = await env.DB.prepare("SELECT * FROM routes WHERE id = ?").bind(routeId).first<RouteRow>();
  if (!route) throw new Error(`no route ${routeId}`);
  const w = windowOf(route);
  const { results } = await env.DB.prepare(`
    SELECT rs.poi_id, rs.route_mile, rs.detour_m, f.json, s.hours IS NOT NULL AS has_hours
    FROM route_stops rs JOIN stops s ON s.id = rs.stop_id
    LEFT JOIN stop_fragments f ON f.stop_id = s.id AND f.window_start = ? AND f.window_end = ?
    WHERE rs.route_id = ? AND s.closed = 0`).bind(w.start, w.end, routeId)
    .all<{ poi_id: string; route_mile: number; detour_m: number; json: string | null; has_hours: number }>();
  const missing = results.filter((r) => r.json === null).length;
  if (missing > 0) throw new NeedsPrepare(missing);
  const version = route.current_version + 1;
  const generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const rows = results as Array<{ poi_id: string; route_mile: number; detour_m: number; json: string }>;
  const entries = routeEntries(rows);
  const body = JSON.stringify(routeHead(route, version, generatedAt, `${origin}/${routeId}/latest.json`)).slice(0, -1) +
    `,"pois":[${entries.map((e) => e.entry).join(",")}]}`;
  const bytes = new TextEncoder().encode(body).length;
  const sha256 = await sha256Hex(body);

  // Change feed: record which entries changed in this version (one batch = one query).
  const { results: prev } = await env.DB.prepare("SELECT poi_id, entry FROM route_entries WHERE route_id = ?")
    .bind(routeId).all<{ poi_id: string; entry: string | null }>();
  const diff = diffEntries(new Map(prev.map((p) => [p.poi_id, p.entry])), entries);

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO route_versions (route_id, version, generated_at, body, bytes, sha256, published_by, stops, last_mile) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(routeId, version, generatedAt, body, bytes, sha256, by, entries.length, rows.length ? Math.max(...rows.map((r) => r.route_mile)) : null),
    // Guard against a concurrent publish: only advance from the version we built on.
    env.DB.prepare("UPDATE routes SET current_version = ?, changed_since = 0, delta_base = COALESCE(delta_base, ?) WHERE id = ? AND current_version = ?")
      .bind(version, version, routeId, route.current_version),
    ...diff.upsert.map((e) =>
      env.DB.prepare(
        "INSERT INTO route_entries (route_id, poi_id, entry, changed_in) VALUES (?, ?, ?, ?) ON CONFLICT(route_id, poi_id) DO UPDATE SET entry = excluded.entry, changed_in = excluded.changed_in",
      ).bind(routeId, e.id, e.entry, version)),
    ...diff.remove.map((id) =>
      env.DB.prepare("UPDATE route_entries SET entry = NULL, changed_in = ? WHERE route_id = ? AND poi_id = ?").bind(version, routeId, id)),
    // Keep the 5 newest versions; Karoos only ever fetch the latest (or changes).
    env.DB.prepare("DELETE FROM route_versions WHERE route_id = ? AND version <= ?").bind(routeId, version - 5),
  ]);
  return {
    routeId, version, bytes, sha256, pois: results.length, expanded: results.filter((r) => r.has_hours).length, failed: [],
    changed: diff.upsert.length, removed: diff.remove.length,
  };
}
