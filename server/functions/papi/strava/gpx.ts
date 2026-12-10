// GET /papi/strava/gpx?id=<route id> → that Strava route as GPX (the rider's own routes only:
// Strava checks the token). Passed straight through; the browser finds the stops.
import { overBudget, spend } from "../../../src/budget.ts";
import { problem, type Env } from "../../../src/env.ts";
import type { SessionUser } from "../../../src/session.ts";
import { stravaBase, stravaGet, StravaAuthError } from "../../../src/strava.ts";

export const onRequestGet: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^\d{1,25}$/.test(id)) return problem(400, "Bad route id");
  if (!(await spend(env, data.user.id, "strava"))) return problem(429, overBudget("strava"));
  try {
    const res = await stravaGet(env, stravaBase(env, request.url), data.user, `/routes/${id}/export_gpx`);
    if (res.status === 404) return problem(404, "Strava doesn't have that route (or it isn't yours)");
    if (!res.ok) return problem(502, `Strava said HTTP ${res.status}`);
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > 30e6) return problem(413, "That route's GPX is over 30 MB");
    return new Response(res.body, {
      headers: {
        "content-type": "application/gpx+xml; charset=utf-8",
        "cache-control": "no-store",
        // Strava's text in our origin: never let a browser treat it as a page.
        "content-disposition": "attachment; filename=route.gpx",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
      },
    });
  } catch (e) {
    return problem(e instanceof StravaAuthError ? 401 : 502, (e as Error).message);
  }
};
