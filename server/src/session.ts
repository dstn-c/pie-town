// Rider sessions (PLAN §5b phase 3): an HttpOnly cookie with a random token; D1 keeps only
// the token's SHA-256, so a database leak doesn't hand out logins.
import type { Env } from "./env.ts";
import { sha256Hex } from "./publish.ts";

export const SESSION_COOKIE = "pt_session";
export const SESSION_DAYS = 30;

export interface SessionUser {
  id: number;
  provider: string;
  provider_id: string;
  tag: string;
  tokens: string | null;
  trusted: number;
}

export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null; // malformed cookie: treat as signed out
      }
    }
  }
  return null;
}

export function cookie(name: string, value: string, opts: { maxAge: number; path?: string }): string {
  return `${name}=${encodeURIComponent(value)}; Max-Age=${opts.maxAge}; Path=${opts.path ?? "/"}; HttpOnly; Secure; SameSite=Lax`;
}

/** A new rider's public tag: "Rider 3F9A". The only name Pie Town shows or stores for them. */
export function newTag(): string {
  return "Rider " + Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export async function startSession(env: Env, userId: number): Promise<string> {
  const token = randomToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(await sha256Hex(token), userId, now.toISOString(), expires.toISOString()),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now.toISOString()),
  ]);
  return cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86_400 });
}

export async function sessionUser(env: Env, request: Request): Promise<SessionUser | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || token.length > 100) return null;
  return env.DB.prepare(
    `SELECT u.id, u.provider, u.provider_id, u.tag, u.tokens, u.trusted FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.blocked = 0`,
  ).bind(await sha256Hex(token), new Date().toISOString()).first<SessionUser>();
}

export async function endSession(env: Env, request: Request): Promise<string> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return cookie(SESSION_COOKIE, "", { maxAge: 0 });
}
