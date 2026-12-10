// POST /papi/routes { name, raceStart?, raceDays?, track, lengthMi } → a new route owned by
// the rider, id = name + random tail. Then send stops to /papi/routes/:id/import, one map
// area at a time, and publish.
import { overBudget, spend } from "../../../src/budget.ts";
import { json, problem, type Env } from "../../../src/env.ts";
import { parseRouteInput, RIDER_MAX_ROUTES, riderRouteId } from "../../../src/imports.ts";
import type { SessionUser } from "../../../src/session.ts";

export const onRequestPost: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  let b: unknown;
  try {
    b = await request.json();
  } catch {
    return problem(400, "Body must be JSON");
  }
  const input = parseRouteInput(b);
  if (typeof input === "string") return problem(400, input);
  if (!input.track) return problem(400, "track is required");
  if (!(await spend(env, data.user.id, "route"))) return problem(429, overBudget("route"));
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM routes WHERE owner_id = ?").bind(data.user.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= RIDER_MAX_ROUTES) return problem(429, `You have ${RIDER_MAX_ROUTES} routes; delete one to add another`);
  const id = riderRouteId(input.name);
  await env.DB.prepare(
    `INSERT INTO routes (id, name, race_start, race_days, current_version, changed_since, track, length_mi, created_by, created_at, owner_id)
     VALUES (?1, ?2, ?3, ?4, 0, 1, ?5, ?6, ?7, ?8, ?9)`,
  ).bind(id, input.name, input.raceStart, input.raceDays, input.track, input.lengthMi, `user:${data.user.id}`, new Date().toISOString(), data.user.id).run();
  return json({ ok: true, id });
};
