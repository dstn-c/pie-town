// Public route files, at the same URLs the Karoo already uses (docs/route-delivery.md):
//   /<routeId>/latest.json              manifest, no-cache
//   /<routeId>/<routeId>.v<N>.json      route file, immutable
import { json, type Env } from "../../src/env.ts";

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

// This route pattern also matches static files like /admin/admin.js: anything that isn't a
// route file falls through to the static assets (Pages runs Functions before assets).
export const onRequestGet: PagesFunction<Env> = async ({ env, params, next }) => {
  const routeId = String(params.routeId);
  const file = String(params.file);
  const isRouteFile = file === "latest.json" || /\.v[0-9]+\.json$/.test(file);
  if (!isRouteFile || routeId === "admin" || routeId === "api") return next();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(routeId)) return notFound();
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
  return new Response(row.body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": "*",
    },
  });
};
