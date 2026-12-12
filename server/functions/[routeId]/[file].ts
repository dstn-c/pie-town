// Public route files, at the same URLs the Karoo already uses (docs/route-delivery.md):
//   /<routeId>/latest.json              manifest, no-cache
//   /<routeId>/<routeId>.v<N>.json      route file, immutable
//   /<routeId>/track.json               simplified course polyline [[lat,lon],...] (or null)
import { CHANGES_LIMIT, changesBody } from "../../src/changes.ts";
import { json, type Env } from "../../src/env.ts";
import { RESERVED_IDS } from "../../src/imports.ts";

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

// This route pattern also matches static files like /admin/admin.js: anything that isn't a
// route file falls through to the static assets (Pages runs Functions before assets).
export const onRequestGet: PagesFunction<Env> = async ({ env, params, next, request }) => {
  const routeId = String(params.routeId);
  const file = String(params.file);
  const isRouteFile = file === "latest.json" || file === "changes" || file === "track.json" || /\.v[0-9]+\.json$/.test(file);
  if (!isRouteFile || RESERVED_IDS.has(routeId)) return next();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(routeId)) return notFound();
  if (file === "changes") return changes(env, routeId, new URL(request.url).searchParams.get("since"));
  if (file === "track.json") {
    const row = await env.DB.prepare(
      `SELECT r.track FROM routes r
       WHERE r.id = ? AND EXISTS (SELECT 1 FROM route_versions v WHERE v.route_id = r.id)`,
    ).bind(routeId).first<{ track: string | null }>();
    if (!row) return notFound();
    let track: Array<[number, number]> | null = null;
    if (row.track) {
      try {
        const parsed = JSON.parse(row.track);
        if (Array.isArray(parsed)) track = parsed as Array<[number, number]>;
      } catch {
        track = null;
      }
    }
    return json(
      { routeId, track },
      { headers: { "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } },
    );
  }
  if (file === "latest.json") {
    const v = await env.DB.prepare(
      "SELECT version, generated_at, bytes, sha256 FROM route_versions WHERE route_id = ? ORDER BY version DESC LIMIT 1",
    ).bind(routeId).first<{ version: number; generated_at: string; bytes: number; sha256: string }>();
    if (!v) return notFound();
    return json(
      { routeId, version: v.version, generatedAt: v.generated_at, file: `${routeId}.v${v.version}.json`, bytes: v.bytes, sha256: v.sha256 },
      { headers: { "cache-control": "no-cache", "access-control-allow-origin": "*" } },
    );
  }
  const m = new RegExp(`^${routeId}\\.v([1-9][0-9]{0,8})\\.json$`).exec(file);
  if (!m) return notFound();
  const row = await env.DB.prepare("SELECT body FROM route_versions WHERE route_id = ? AND version = ?")
    .bind(routeId, Number(m[1])).first<{ body: string }>();
  if (!row) return notFound();
  // ?offset=&length=: a byte range, so a big file can come over karoo-ext's phone link
  // (≤ 100 kB per request) in pieces. The Karoo checks the whole against latest.json's sha256.
  const q = new URL(request.url).searchParams;
  if (q.has("offset")) {
    const offset = Number(q.get("offset"));
    const length = Math.min(Number(q.get("length") ?? 90_000), 90_000);
    const bytes = new TextEncoder().encode(row.body);
    if (!Number.isInteger(offset) || offset < 0 || offset > bytes.length || !Number.isInteger(length) || length < 1) {
      return json({ error: "bad offset/length", total: bytes.length }, { status: 416 });
    }
    return new Response(bytes.slice(offset, offset + length), {
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
        "x-total-bytes": String(bytes.length),
        "access-control-allow-origin": "*",
      },
    });
  }
  return new Response(row.body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": "*",
    },
  });
};

/**
 *   /<routeId>/changes?since=N   entries changed after version N (the Karoo has N)
 * 200 with upsert/remove, 200 {"upToDate":true}, 410 if N predates change tracking (use the
 * full file), 413 if the changes are too big for karoo-ext's phone link (use the full file).
 */
async function changes(env: Env, routeId: string, sinceParam: string | null): Promise<Response> {
  const since = Number(sinceParam);
  if (!Number.isInteger(since) || since < 0) return json({ error: "since must be a version number" }, { status: 400 });
  const route = await env.DB.prepare(
    `SELECT r.delta_base, v.version, v.generated_at, v.body IS NOT NULL AS ok,
            COALESCE(v.stops, (SELECT COUNT(*) FROM route_entries e WHERE e.route_id = r.id AND e.entry IS NOT NULL)) AS count
     FROM routes r JOIN route_versions v ON v.route_id = r.id
     WHERE r.id = ? ORDER BY v.version DESC LIMIT 1`,
  ).bind(routeId).first<{ delta_base: number | null; version: number; generated_at: string; count: number }>();
  if (!route) return notFound();
  const head = { "cache-control": "no-cache", "access-control-allow-origin": "*" };
  if (since >= route.version) return json({ routeId, upToDate: true, to: route.version }, { headers: head });
  if (route.delta_base === null || since < route.delta_base) {
    return json({ error: "too old for changes; download the full file", from: since, deltaBase: route.delta_base }, { status: 410, headers: head });
  }
  // Header fields of the latest version, from its stored body's first bytes (before "pois").
  const v = await env.DB.prepare("SELECT substr(body, 1, 400) AS start FROM route_versions WHERE route_id = ? AND version = ?")
    .bind(routeId, route.version).first<{ start: string }>();
  const hoursWindow = /"hoursWindow":\[(\d+),(\d+)\]/.exec(v?.start ?? "");
  const updateUrl = /"updateUrl":"([^"]+)"/.exec(v?.start ?? "");
  const { results } = await env.DB.prepare(
    "SELECT poi_id, entry FROM route_entries WHERE route_id = ? AND changed_in > ? ORDER BY poi_id",
  ).bind(routeId, since).all<{ poi_id: string; entry: string | null }>();
  const body = changesBody(
    {
      routeId, from: since, to: route.version, generatedAt: route.generated_at, timezoneStrategy: "per-poi",
      ...(hoursWindow ? { hoursWindow: [Number(hoursWindow[1]), Number(hoursWindow[2])] as [number, number] } : {}),
      updateUrl: updateUrl ? updateUrl[1] : "", count: route.count,
    },
    results.filter((r) => r.entry !== null).map((r) => r.entry!),
    results.filter((r) => r.entry === null).map((r) => r.poi_id),
  );
  const bytes = new TextEncoder().encode(body).length;
  if (bytes > CHANGES_LIMIT) {
    return json({ error: "changes too big for the phone link; download the full file", bytes }, { status: 413, headers: head });
  }
  return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", ...head } });
}
