// GET /papi/strava/routes?page=N → the rider's saved Strava routes (30 per page).
import { overBudget, spend } from "../../../src/budget.ts";
import { json, problem, type Env } from "../../../src/env.ts";
import type { SessionUser } from "../../../src/session.ts";
import { athleteIdOf, stravaBase, stravaGet, StravaAuthError } from "../../../src/strava.ts";

export const onRequestGet: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  if (data.user.provider !== "strava") return problem(400, "Not a Strava account");
  if (!(await spend(env, data.user.id, "strava"))) return problem(429, overBudget("strava"));
  const page = Math.max(1, Math.min(50, Number(new URL(request.url).searchParams.get("page")) || 1));
  try {
    const athlete = await athleteIdOf(env, data.user);
    const res = await stravaGet(env, stravaBase(env, request.url), data.user, `/athletes/${athlete}/routes?page=${page}&per_page=30`);
    if (!res.ok) return problem(502, `Strava said HTTP ${res.status}`);
    const list = (await res.json()) as any[];
    return json({
      page,
      more: list.length === 30,
      routes: list.map((r) => ({
        id: String(r.id_str ?? r.id),
        name: String(r.name ?? "Untitled route"),
        miles: Math.round((Number(r.distance) / 1609.344) * 10) / 10,
        climbFt: Math.round(Number(r.elevation_gain) * 3.28084),
        private: !!r.private,
        type: r.type === 2 ? "run" : "ride",
        updatedAt: r.updated_at ?? null,
      })),
    });
  } catch (e) {
    return problem(e instanceof StravaAuthError ? 401 : 502, (e as Error).message);
  }
};
