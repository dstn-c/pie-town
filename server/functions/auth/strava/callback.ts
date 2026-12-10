// GET /auth/strava/callback?code=&state=&scope= ← Strava after the rider approves.
import type { Env } from "../../../src/env.ts";
import { cookie, readCookie, startSession } from "../../../src/session.ts";
import { exchangeCode, sealTokens, stravaBase, stravaConfigured } from "../../../src/strava.ts";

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
    const name = [r.athlete.firstname, r.athlete.lastname ? r.athlete.lastname.slice(0, 1) + "." : ""].filter(Boolean).join(" ").trim() || null;
    const tokens = await sealTokens(env, { access: r.access_token, refresh: r.refresh_token, expiresAt: r.expires_at, scope });
    const now = new Date().toISOString();
    const user = await env.DB.prepare(
      `INSERT INTO users (provider, provider_id, name, tokens, created_at, last_seen) VALUES ('strava', ?1, ?2, ?3, ?4, ?4)
       ON CONFLICT(provider, provider_id) DO UPDATE SET name = excluded.name, tokens = excluded.tokens, last_seen = excluded.last_seen
       RETURNING id, blocked`,
    ).bind(String(r.athlete.id), name, tokens, now).first<{ id: number; blocked: number }>();
    if (!user) throw new Error("couldn't save your account");
    if (user.blocked) return back("This account can't add routes");
    const headers = new Headers();
    headers.append("set-cookie", await startSession(env, user.id));
    return back(null, headers);
  } catch (e) {
    return back((e as Error).message);
  }
};
