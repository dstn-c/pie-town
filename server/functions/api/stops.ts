// GET   /api/stops?id=<stop id>  → the stop, its routes and its change history
// PATCH /api/stops?id=<stop id>  → edit hours / hoursSource / hoursVerifiedAt / notes / closed / name
// (Stop ids contain ':' and '/', so they travel in the query string.)
import { json, problem, type Env } from "../../src/env.ts";
import type { StopRow } from "../../src/publish.ts";
import { holdFor, holdMessage, isSafetyEdit } from "../../src/races.ts";
import { applyEdit, validateEdit } from "../../src/stop-edit.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return problem(400, "id is required");
  const stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(id).first();
  if (!stop) return problem(404, `No stop ${id}`);
  const routes = await env.DB.prepare("SELECT route_id, poi_id, route_mile, detour_m FROM route_stops WHERE stop_id = ? ORDER BY route_id, route_mile").bind(id).all();
  const changes = await env.DB.prepare("SELECT * FROM changes WHERE stop_id = ? ORDER BY seq DESC LIMIT 50").bind(id).all();
  const pending = await env.DB.prepare("SELECT COUNT(*) AS n FROM suggestions WHERE stop_id = ? AND status = 'pending'").bind(id).first<{ n: number }>();
  return json({ stop, routes: routes.results, changes: changes.results, pendingSuggestions: pending?.n ?? 0 });
};

export const onRequestPatch: PagesFunction<Env, any, { user: string }> = async ({ env, request, data }) => {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return problem(400, "id is required");
  const stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(id).first<StopRow>();
  if (!stop) return problem(404, `No stop ${id}`);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return problem(400, "Body must be JSON");
  }

  const v = validateEdit(stop, body);
  if ("error" in v) return json(v, { status: 400 });
  // During a race hold only closures (safety) go through, for moderators too.
  const hold = await holdFor(env, stop.id);
  if (hold && !isSafetyEdit(v.next)) return problem(409, `${holdMessage(hold)} Only closures can be applied during the race.`);
  const r = await applyEdit(env, stop, v.next, data.user);
  return json({ stop: r.stop, changed: r.changed });
};
