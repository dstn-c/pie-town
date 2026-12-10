// GET /auth/strava/start → Strava's consent page (PLAN §5b phase 3).
import { problem, type Env } from "../../../src/env.ts";
import { cookie, randomToken } from "../../../src/session.ts";
import { authorizeUrl, stravaBase, stravaConfigured } from "../../../src/strava.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  if (!stravaConfigured(env)) return problem(503, "Strava sign-in isn't set up on this server yet (STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET).");
  const url = new URL(request.url);
  const state = randomToken(18);
  const to = authorizeUrl(stravaBase(env, request.url), env.STRAVA_CLIENT_ID!.trim(), `${url.origin}/auth/strava/callback`, state);
  return new Response(null, {
    status: 302,
    headers: { location: to, "set-cookie": cookie("pt_oauth", state, { maxAge: 600, path: "/auth" }), "cache-control": "no-store" },
  });
};
