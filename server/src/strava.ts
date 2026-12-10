// Strava sign-in and route access (PLAN §5b phase 3). Riders' Strava tokens are stored
// encrypted (AES-GCM, key derived from the app's client secret) and used only to list their
// routes and fetch a route's GPX when they ask for it.
import { isLocal, type Env } from "./env.ts";
import type { SessionUser } from "./session.ts";

export const STRAVA_SCOPE = "read,read_all"; // read_all: riders' private routes too

export function stravaBase(env: Env, requestUrl: string): string {
  return env.STRAVA_BASE_URL && isLocal(requestUrl) ? env.STRAVA_BASE_URL.replace(/\/$/, "") : "https://www.strava.com";
}

export function stravaConfigured(env: Env): boolean {
  return !!(env.STRAVA_CLIENT_ID?.trim() && env.STRAVA_CLIENT_SECRET?.trim());
}

export function authorizeUrl(base: string, clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({ client_id: clientId, response_type: "code", redirect_uri: redirectUri, approval_prompt: "auto", scope: STRAVA_SCOPE, state });
  return `${base}/oauth/authorize?${q}`;
}

export interface StravaTokens { access: string; refresh: string; expiresAt: number; scope: string; athleteId?: string }

interface TokenReply {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete?: { id: number; firstname?: string; lastname?: string };
}

async function tokenRequest(env: Env, base: string, params: Record<string, string>): Promise<TokenReply> {
  const res = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID!.trim(), client_secret: env.STRAVA_CLIENT_SECRET!.trim(), ...params }),
  });
  if (!res.ok) throw new Error(`Strava sign-in failed (HTTP ${res.status})`);
  const r = (await res.json()) as TokenReply;
  if (!r.access_token || !r.refresh_token) throw new Error("Strava sign-in failed (no token)");
  return r;
}

export const exchangeCode = (env: Env, base: string, code: string) => tokenRequest(env, base, { code, grant_type: "authorization_code" });

// --- token encryption -------------------------------------------------------

async function key(env: Env): Promise<CryptoKey> {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.STRAVA_CLIENT_SECRET!.trim()), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("pie-town"), info: new TextEncoder().encode("strava tokens v1") },
    raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function sealTokens(env: Env, t: StravaTokens): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), new TextEncoder().encode(JSON.stringify(t))));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function openTokens(env: Env, sealed: string): Promise<StravaTokens> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("bad token record");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await key(env), unb64(ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

/**
 * What D1 stores instead of the Strava athlete id: an HMAC of it (key derived from the client
 * secret), so the users table can't be tied back to Strava accounts on its own. The raw id is
 * kept only inside the encrypted tokens, for the routes API.
 */
export async function athleteKey(env: Env, athleteId: string): Promise<string> {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.STRAVA_CLIENT_SECRET!.trim()), "HKDF", false, ["deriveKey"]);
  const k = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("pie-town"), info: new TextEncoder().encode("athlete id v1") },
    raw, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`strava:${athleteId}`)));
  return "h1:" + Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The rider's Strava athlete id, from their encrypted tokens (older sign-ins: sign in again). */
export async function athleteIdOf(env: Env, user: SessionUser): Promise<string> {
  try {
    const t = user.tokens ? await openTokens(env, user.tokens) : null;
    if (t?.athleteId) return t.athleteId;
  } catch { /* fall through */ }
  throw new StravaAuthError("Please sign in with Strava again");
}

// --- API --------------------------------------------------------------------

export class StravaAuthError extends Error {}

/** A valid access token for the user, refreshed (and saved) if it expires within 5 minutes. */
export async function accessToken(env: Env, base: string, user: SessionUser): Promise<string> {
  if (!user.tokens) throw new StravaAuthError("Not connected to Strava");
  let t: StravaTokens;
  try {
    t = await openTokens(env, user.tokens);
  } catch {
    throw new StravaAuthError("Strava connection needs renewing");
  }
  if (t.expiresAt - 300 > Date.now() / 1000) return t.access;
  let r: TokenReply;
  try {
    r = await tokenRequest(env, base, { refresh_token: t.refresh, grant_type: "refresh_token" });
  } catch {
    throw new StravaAuthError("Strava connection expired; sign in again");
  }
  const next = { ...t, access: r.access_token, refresh: r.refresh_token, expiresAt: r.expires_at };
  await env.DB.prepare("UPDATE users SET tokens = ? WHERE id = ?").bind(await sealTokens(env, next), user.id).run();
  return next.access;
}

export async function stravaGet(env: Env, base: string, user: SessionUser, path: string): Promise<Response> {
  const res = await fetch(`${base}/api/v3${path}`, { headers: { authorization: `Bearer ${await accessToken(env, base, user)}` } });
  if (res.status === 401) throw new StravaAuthError("Strava connection expired; sign in again");
  if (res.status === 429) throw new Error("Strava is rate-limiting Pie Town right now; try again in 15 minutes");
  return res;
}

export async function deauthorize(env: Env, base: string, user: SessionUser): Promise<void> {
  try {
    const token = await accessToken(env, base, user);
    await fetch(`${base}/oauth/deauthorize`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  } catch { /* best effort: the account is deleted either way */ }
}
