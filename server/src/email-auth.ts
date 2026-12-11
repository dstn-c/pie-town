// Privacy-preserving passwordless email magic-link sign-in (PLAN §5c step 5).
// Raw email addresses are NEVER written to D1: Pie Town sends a one-time 15-minute
// sign-in link via Resend, discards the email address, and stores only a keyed HMAC
// hash of the normalized address plus a SHA-256 hash of the short-lived login token.
import type { Env } from "./env.ts";
import { sha256Hex } from "./publish.ts";
import { newTag, randomToken } from "./session.ts";

export type EmailAuthEnv = Env & {
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  AUTH_SECRET?: string;
};

export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
export const RATE_LIMIT_MAX = 5;
export const DEFAULT_EMAIL_FROM = "Pie Town <login@pietown.bike>";

/** Trim, lowercase, and validate basic email syntax (max 254 chars). Returns null if invalid. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  if (/[\x00-\x1f\x7f\s<>]/.test(email)) return null;
  const at = email.indexOf("@");
  if (at <= 0 || at !== email.lastIndexOf("@")) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || domain.length < 3) return null;
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return null;
  const labels = domain.split(".");
  if (labels.some((l) => !l || l.startsWith("-") || l.endsWith("-"))) return null;
  return email;
}

export function emailSecret(env: EmailAuthEnv, allowDevFallback = false): string | null {
  const s = env.AUTH_SECRET?.trim() || env.STRAVA_CLIENT_SECRET?.trim();
  if (s) return s;
  return allowDevFallback ? "dev-secret" : null;
}

export function emailConfigured(env: EmailAuthEnv): boolean {
  return Boolean(env.RESEND_API_KEY?.trim() && (env.AUTH_SECRET?.trim() || env.STRAVA_CLIENT_SECRET?.trim()));
}

/**
 * Keyed HMAC-SHA256 of the normalized email address ("email:" + normalizedEmail),
 * using the same HKDF -> HMAC pattern as athleteKey in src/strava.ts.
 */
export async function emailKey(
  env: EmailAuthEnv,
  normalizedEmail: string,
  opts: { allowDevFallback?: boolean } = {},
): Promise<string> {
  const secret = emailSecret(env, opts.allowDevFallback);
  if (!secret) throw new Error("Email sign-in secret is not configured");
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  const k = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("pie-town"), info: new TextEncoder().encode("email id v1") },
    raw,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`email:${normalizedEmail}`)));
  return "h1:" + Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type CreateTokenResult =
  | { ok: true; token: string; tokenHash: string; expiresAt: string }
  | { ok: false; reason: "rate_limited" };

/**
 * Enforce the per-email rate limit (max 5 tokens per 60 minutes), prune expired tokens
 * outside the rate-limit window, and store a fresh single-use 15-minute token hash.
 */
export async function createMagicToken(
  env: EmailAuthEnv,
  emailHash: string,
  now: Date = new Date(),
): Promise<CreateTokenResult> {
  const nowIso = now.toISOString();
  const windowStartIso = new Date(now.getTime() - RATE_LIMIT_WINDOW_MS).toISOString();

  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM email_tokens WHERE email_hash = ? AND created_at >= ?",
  ).bind(emailHash, windowStartIso).first<{ n: number }>();

  if ((recent?.n ?? 0) >= RATE_LIMIT_MAX) {
    return { ok: false, reason: "rate_limited" };
  }

  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(now.getTime() + MAGIC_LINK_TTL_MS).toISOString();

  await env.DB.batch([
    env.DB.prepare("DELETE FROM email_tokens WHERE expires_at < ? AND created_at < ?").bind(nowIso, windowStartIso),
    env.DB.prepare(
      "INSERT INTO email_tokens (token_hash, email_hash, created_at, expires_at) VALUES (?, ?, ?, ?)",
    ).bind(tokenHash, emailHash, nowIso, expiresAt),
  ]);

  return { ok: true, token, tokenHash, expiresAt };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Send the 15-minute magic sign-in link via Resend API. */
export async function sendMagicLink(
  env: EmailAuthEnv,
  toEmail: string,
  magicUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) throw new Error("Resend API key is not configured");
  const from = env.EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM;
  const safeUrl = escapeHtml(magicUrl);

  const text = [
    "Sign in to Pie Town",
    "",
    "Open this link to sign in (good for 15 minutes, single use):",
    magicUrl,
    "",
    "Pie Town doesn't store your email address. If you didn't ask for this link, you can ignore this email.",
  ].join("\n");

  const html = [
    "<p>Open this link to sign in to Pie Town (good for 15 minutes, single use):</p>",
    `<p><a href="${safeUrl}">Sign in to Pie Town</a></p>`,
    `<p style="color:#666;font-size:13px">Or copy this link: ${safeUrl}</p>`,
    `<p style="color:#666;font-size:13px">Pie Town doesn't store your email address. If you didn't ask for this link, you can ignore this email.</p>`,
  ].join("\n");

  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject: "Sign in to Pie Town",
      text,
      html,
    }),
  });

  if (!res.ok) {
    throw new Error(`Email delivery failed (HTTP ${res.status})`);
  }
}

export type ConsumeResult =
  | { ok: true; user: { id: number; tag: string } }
  | { ok: false; reason: "invalid" | "expired" | "blocked"; message: string };

/**
 * Atomically consume a single-use magic-link token, check expiration, upsert the rider's
 * anonymous email account (provider = 'email', provider_id = email_hash, tokens = NULL),
 * and reject blocked accounts.
 */
export async function consumeMagicLink(
  env: EmailAuthEnv,
  token: string,
  now: Date = new Date(),
): Promise<ConsumeResult> {
  const clean = token.trim();
  if (!clean || clean.length > 200) {
    return { ok: false, reason: "invalid", message: "That sign-in link is invalid or has already been used. Ask for a new one." };
  }

  const nowIso = now.toISOString();
  const tokenHash = await sha256Hex(clean);

  // Single atomic DELETE ... RETURNING guarantees the token can only be consumed once.
  const row = await env.DB.prepare(
    "DELETE FROM email_tokens WHERE token_hash = ? RETURNING email_hash, expires_at",
  ).bind(tokenHash).first<{ email_hash: string; expires_at: string }>();

  if (!row) {
    return { ok: false, reason: "invalid", message: "That sign-in link is invalid or has already been used. Ask for a new one." };
  }
  if (row.expires_at <= nowIso) {
    return { ok: false, reason: "expired", message: "That sign-in link has expired. Ask for a new one." };
  }

  let user: { id: number; blocked: number; tag: string } | null = null;
  for (let attempt = 0; !user && attempt < 5; attempt++) {
    try {
      user = await env.DB.prepare(
        `INSERT INTO users (provider, provider_id, tag, tokens, created_at, last_seen) VALUES ('email', ?1, ?2, NULL, ?3, ?3)
         ON CONFLICT(provider, provider_id) DO UPDATE SET last_seen = excluded.last_seen
         RETURNING id, blocked, tag`,
      ).bind(row.email_hash, newTag(), nowIso).first<{ id: number; blocked: number; tag: string }>();
    } catch (e) {
      if (!/UNIQUE.*tag/i.test(String((e as Error).message))) throw e; // tag collision: try another
    }
  }
  if (!user) throw new Error("Couldn't save your account");
  if (user.blocked) {
    return { ok: false, reason: "blocked", message: "This account can't sign in" };
  }
  return { ok: true, user: { id: user.id, tag: user.tag } };
}
