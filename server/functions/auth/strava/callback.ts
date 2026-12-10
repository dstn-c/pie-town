// GET /auth/strava/callback?code=&state=&scope= ← Strava after the rider approves.
import type { Env } from "../../../src/env.ts";
import { cookie, newTag, readCookie, startSession } from "../../../src/session.ts";
import { athleteKey, exchangeCode, sealTokens, stravaBase, stravaConfigured } from "../../../src/strava.ts";

const back = (msg: string | null, headers: Headers = new Headers()) => {
  headers.set("location", msg ? `/my/?error=${encodeURIComponent(msg)}` : "/my/");
  headers.set("cache-control", "no-store");
  headers.append("set-cookie", cookie("pt_oauth", "", { maxAge: 0, path: "/auth" }));
  return new Response(null, { status: 302, headers });
};

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  if (!stravaConfigured(env)) return back("Strava sign-in isn't set up on this server yet");
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const expected = readCookie(request, "pt_oauth");
  if (!state || !expected || state !== expected) return back("Sign-in expired or came from another page; please try again");
  if (url.searchParams.get("error")) return back("Strava sign-in was cancelled");
  const code = url.searchParams.get("code");
  if (!code) return back("Strava didn't send a sign-in code");
  const scope = url.searchParams.get("scope") ?? "";

  try {
    const base = stravaBase(env, request.url);
    const r = await exchangeCode(env, base, code);
    if (!r.athlete?.id) throw new Error("Strava didn't say who you are");
    // Strava sends the athlete's name; Pie Town doesn't keep it. The account is a keyed hash
    // of the athlete id plus a random tag ("Rider 3F9A") that moderators and other riders see.
    const athleteId = String(r.athlete.id);
    const key = await athleteKey(env, athleteId);
    const tokens = await sealTokens(env, { access: r.access_token, refresh: r.refresh_token, expiresAt: r.expires_at, scope, athleteId });
    const now = new Date().toISOString();
    // Accounts made before ids were hashed: move them over (keeps their routes and trust).
    await env.DB.prepare("UPDATE users SET provider_id = ?1 WHERE provider = 'strava' AND provider_id = ?2").bind(key, athleteId).run();
    let user: { id: number; blocked: number } | null = null;
    for (let attempt = 0; !user && attempt < 3; attempt++) {
      try {
        user = await env.DB.prepare(
          `INSERT INTO users (provider, provider_id, tag, tokens, created_at, last_seen) VALUES ('strava', ?1, ?2, ?3, ?4, ?4)
           ON CONFLICT(provider, provider_id) DO UPDATE SET tokens = excluded.tokens, last_seen = excluded.last_seen
           RETURNING id, blocked`,
        ).bind(key, newTag(), tokens, now).first<{ id: number; blocked: number }>();
      } catch (e) {
        if (!/UNIQUE.*tag/i.test(String((e as Error).message))) throw e; // tag collision: try another
      }
    }
    if (!user) throw new Error("couldn't save your account");
    if (user.blocked) return back("This account can't add routes");
    const headers = new Headers();
    headers.append("set-cookie", await startSession(env, user.id));
    return back(null, headers);
  } catch (e) {
    return back((e as Error).message);
  }
};
