// GET   /api/stops?id=<stop id>  → the stop, its routes and its change history
// PATCH /api/stops?id=<stop id>  → edit hours / hoursSource / hoursVerifiedAt / notes / closed / name
// (Stop ids contain ':' and '/', so they travel in the query string.)
import { json, problem, type Env } from "../../src/env.ts";
import { rebuildStopFragments } from "../../src/fragments.ts";
import { checkHours } from "../../src/hours.ts";
import type { StopRow } from "../../src/publish.ts";

const SOURCES = new Set(["osm", "phone_call", "rider_report", "community_sheet"]);

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return problem(400, "id is required");
  const stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(id).first();
  if (!stop) return problem(404, `No stop ${id}`);
  const routes = await env.DB.prepare("SELECT route_id, poi_id, route_mile, detour_m FROM route_stops WHERE stop_id = ? ORDER BY route_id, route_mile").bind(id).all();
  const changes = await env.DB.prepare("SELECT * FROM changes WHERE stop_id = ? ORDER BY seq DESC LIMIT 50").bind(id).all();
  return json({ stop, routes: routes.results, changes: changes.results });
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

  const next: Partial<StopRow> = {};
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : v === null ? null : undefined);
  if ("hours" in body) {
    const h = str(body.hours);
    if (h === undefined) return problem(400, "hours must be a string or null");
    if (h) {
      const c = checkHours(h, stop);
      if (c.error) return json({ error: `Hours not saved. ${c.error}`, suggestion: c.suggestion }, { status: 400 });
      next.hours = c.normalized ?? h;
    } else {
      next.hours = null;
    }
  }
  if ("hoursSource" in body) {
    const s = str(body.hoursSource);
    if (s !== null && (s === undefined || !SOURCES.has(s))) return problem(400, `hoursSource must be one of ${[...SOURCES].join(", ")}`);
    next.hours_source = s;
  }
  if ("hoursVerifiedAt" in body) {
    const d = str(body.hoursVerifiedAt);
    if (d !== null && (d === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d)))) return problem(400, "hoursVerifiedAt must be YYYY-MM-DD");
    next.hours_verified_at = d || null;
  }
  if ("notes" in body) {
    const n = str(body.notes);
    if (n === undefined) return problem(400, "notes must be a string or null");
    if (n && n.length > 500) return problem(400, "notes: 500 characters at most");
    next.notes = n || null;
  }
  if ("name" in body) {
    const n = str(body.name);
    if (!n) return problem(400, "name can't be empty");
    next.name = n;
  }
  if ("closed" in body) {
    if (typeof body.closed !== "boolean") return problem(400, "closed must be true or false");
    next.closed = body.closed ? 1 : 0;
  }
  // Editing hours without saying where they came from: the person editing is the source.
  if (next.hours !== undefined && next.hours !== stop.hours && !("hoursSource" in body)) next.hours_source = next.hours ? "phone_call" : null;

  const changed = (Object.keys(next) as Array<keyof StopRow>).filter((k) => next[k] !== stop[k]);
  if (changed.length === 0) return json({ stop, changed: [] });
  const at = new Date().toISOString();
  const statements = [
    env.DB.prepare(`UPDATE stops SET ${changed.map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`)
      .bind(...changed.map((k) => next[k] as any), at, data.user, id),
    ...changed.map((k) =>
      env.DB.prepare("INSERT INTO changes (stop_id, at, by, field, old, new) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, at, data.user, k, stop[k] === null ? null : String(stop[k]), next[k] === null ? null : String(next[k])),
    ),
    env.DB.prepare("UPDATE routes SET changed_since = 1 WHERE id IN (SELECT route_id FROM route_stops WHERE stop_id = ?)").bind(id),
  ];
  await env.DB.batch(statements);
  const updated = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(id).first<StopRow>();
  // Precompute this stop's route-file entries now, so Publish stays cheap.
  await rebuildStopFragments(env, updated!);
  return json({ stop: updated, changed });
};
