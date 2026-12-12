// Race holds for moderators (behind Cloudflare Access like the rest of /api). src/races.ts.
//   GET  /api/races            → all races, newest first
//   POST /api/races            {id, name, routeId, startsAt, endsAt} → add or update one
//   DELETE /api/races?id=…     → remove one (held fixes stay pending for moderators)
import { json, problem, type Env } from "../../../src/env.ts";
import { validateRace } from "../../../src/races.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT r.*, (SELECT name FROM routes WHERE id = r.route_id) AS route_name FROM races r ORDER BY starts_at DESC`,
  ).all();
  return json({ races: results });
};

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  let body: Record<string, unknown>;
  try { body = (await request.json()) as Record<string, unknown>; } catch { return problem(400, "Body must be JSON"); }
  const v = validateRace(body);
  if ("error" in v) return problem(400, v.error);
  const route = await env.DB.prepare("SELECT id FROM routes WHERE id = ?").bind(v.routeId).first();
  if (!route) return problem(404, `No route ${v.routeId}`);
  await env.DB.prepare(
    `INSERT INTO races (id, name, route_id, starts_at, ends_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(id) DO UPDATE SET name = ?2, route_id = ?3, starts_at = ?4, ends_at = ?5, released_at = NULL`,
  ).bind(v.id, v.name, v.routeId, v.startsAt, v.endsAt, new Date().toISOString()).run();
  return json({ race: v });
};

export const onRequestDelete: PagesFunction<Env> = async ({ env, request }) => {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return problem(400, "id is required");
  await env.DB.prepare("DELETE FROM races WHERE id = ?").bind(id).run();
  return json({ deleted: id });
};
