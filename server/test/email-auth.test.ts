// Tests for privacy-preserving passwordless email magic-link sign-in (PLAN §5c step 5).
import assert from "node:assert/strict";
import { test } from "node:test";
import { handleEmailCallback } from "../functions/auth/email/callback.ts";
import { handleEmailStart } from "../functions/auth/email/start.ts";
import {
  MAGIC_LINK_TTL_MS,
  RATE_LIMIT_MAX,
  RATE_LIMIT_WINDOW_MS,
  emailConfigured,
  emailKey,
  normalizeEmail,
  type EmailAuthEnv,
} from "../src/email-auth.ts";
import { SESSION_COOKIE, sessionUser } from "../src/session.ts";
import { testDb } from "./d1.ts";

const ORIGIN = "https://pietown.bike";

function makeEnv(d1: D1Database, extra: Partial<EmailAuthEnv> = {}): EmailAuthEnv {
  return {
    DB: d1,
    ASSETS: { fetch: async () => new Response("not found", { status: 404 }) } as unknown as Fetcher,
    RESEND_API_KEY: "re_test_key_123",
    AUTH_SECRET: "test-auth-secret",
    ...extra,
  };
}

function makeStartRequest(body: unknown, opts: { origin?: string | null; url?: string } = {}): Request {
  const url = opts.url ?? `${ORIGIN}/auth/email/start`;
  const headers = new Headers({ "content-type": "application/json" });
  const origin = opts.origin === undefined ? new URL(url).origin : opts.origin;
  if (origin !== null) headers.set("origin", origin);
  return new Request(url, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function cookiePairFrom(res: Response, name: string): string | null {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return null;
  const part = setCookie.split(";")[0];
  return part.startsWith(`${name}=`) ? part : null;
}

function mockResend(status = 200) {
  const calls: Array<{ url: string; auth: string | null; body: any }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, auth: headers.get("authorization"), body });
    return new Response(status < 300 ? JSON.stringify({ id: "email_1" }) : "error", { status });
  };
  return { fetchImpl, calls };
}

function extractMagicUrl(text: string): string {
  const m = /https?:\/\/[^\s"'<>]+\/auth\/email\/callback\?token=[^\s"'<>]+/.exec(text);
  assert.ok(m, `expected magic URL in email text: ${text}`);
  return m[0];
}

test("normalizeEmail trims, lowercases, and rejects invalid addresses", () => {
  assert.equal(normalizeEmail("  Rider.One+td@Example.COM "), "rider.one+td@example.com");
  assert.equal(normalizeEmail(""), null);
  assert.equal(normalizeEmail("not-an-email"), null);
  assert.equal(normalizeEmail("a@b"), null);
  assert.equal(normalizeEmail("a@.example.com"), null);
  assert.equal(normalizeEmail("a@example..com"), null);
  assert.equal(normalizeEmail("a b@example.com"), null);
  assert.equal(normalizeEmail("a<b@example.com"), null);
  assert.equal(normalizeEmail("a".repeat(65) + "@example.com"), null);
  assert.equal(normalizeEmail("a@" + "b".repeat(250) + ".com"), null);
  assert.equal(normalizeEmail(123), null);
});

test("emailConfigured and emailKey use AUTH_SECRET or STRAVA_CLIENT_SECRET", async () => {
  const { d1 } = testDb();
  assert.equal(emailConfigured(makeEnv(d1, { RESEND_API_KEY: undefined })), false);
  assert.equal(emailConfigured(makeEnv(d1, { AUTH_SECRET: undefined, STRAVA_CLIENT_SECRET: undefined })), false);
  assert.equal(emailConfigured(makeEnv(d1, { AUTH_SECRET: undefined, STRAVA_CLIENT_SECRET: "strava-sec" })), true);
  assert.equal(emailConfigured(makeEnv(d1)), true);

  const k1 = await emailKey(makeEnv(d1, { AUTH_SECRET: "sec-a" }), "rider@example.com");
  const k2 = await emailKey(makeEnv(d1, { AUTH_SECRET: "sec-a" }), "rider@example.com");
  const k3 = await emailKey(makeEnv(d1, { AUTH_SECRET: "sec-b" }), "rider@example.com");
  const k4 = await emailKey(makeEnv(d1, { AUTH_SECRET: undefined, STRAVA_CLIENT_SECRET: "sec-a" }), "rider@example.com");
  assert.match(k1, /^h1:[0-9a-f]{64}$/);
  assert.equal(k1, k2);
  assert.equal(k1, k4);
  assert.notEqual(k1, k3);
});

test("full start -> callback -> session flow never stores raw email in D1 and preserves returning rider tag", async () => {
  const { db, d1 } = testDb();
  const env = makeEnv(d1, { EMAIL_FROM: "Pie Town <hello@pietown.bike>" });
  const resend = mockResend(200);
  const rawEmail = "Divide.Rider@Example.COM";
  const normalized = "divide.rider@example.com";
  const t0 = new Date("2026-12-11T12:00:00Z");

  // 1. Start sign-in
  const startRes = await handleEmailStart(env, makeStartRequest({ email: rawEmail }), { fetchImpl: resend.fetchImpl, now: t0 });
  assert.equal(startRes.status, 200);
  const startJson = (await startRes.json()) as any;
  assert.equal(startJson.ok, true);
  assert.equal(startJson.devLink, undefined);
  assert.equal(resend.calls.length, 1);
  assert.equal(resend.calls[0].url, "https://api.resend.com/emails");
  assert.equal(resend.calls[0].auth, "Bearer re_test_key_123");
  assert.equal(resend.calls[0].body.from, "Pie Town <hello@pietown.bike>");
  assert.deepEqual(resend.calls[0].body.to, [normalized]);
  assert.equal(resend.calls[0].body.subject, "Sign in to Pie Town");
  const magicUrl = extractMagicUrl(resend.calls[0].body.text);
  assert.ok(resend.calls[0].body.html.includes(magicUrl));

  // Verify raw email is NOT stored anywhere in D1 before callback
  const dumpTables = () =>
    JSON.stringify({
      email_tokens: db.prepare("SELECT * FROM email_tokens").all(),
      users: db.prepare("SELECT * FROM users").all(),
      sessions: db.prepare("SELECT * FROM sessions").all(),
    }).toLowerCase();
  assert.equal(dumpTables().includes("divide.rider"), false, "raw email must not appear in D1");
  assert.equal(dumpTables().includes("example.com"), false, "raw email domain must not appear in D1");

  // 2. Callback consumes token, creates anonymous email user, and sets session cookie
  const cbRes = await handleEmailCallback(env, new Request(magicUrl), { now: new Date(t0.getTime() + 60_000) });
  assert.equal(cbRes.status, 302);
  assert.equal(cbRes.headers.get("location"), "/my/");
  assert.equal(cbRes.headers.get("cache-control"), "no-store");
  const sessionCookie = cookiePairFrom(cbRes, SESSION_COOKIE);
  assert.ok(sessionCookie, "expected pt_session cookie");

  // Verify raw email is still NOT stored anywhere in D1 after callback
  assert.equal(dumpTables().includes("divide.rider"), false, "raw email must not appear in D1 after callback");
  assert.equal(dumpTables().includes("example.com"), false, "raw email domain must not appear in D1 after callback");

  // 3. Session resolves to the email user
  const user = await sessionUser(env, new Request(`${ORIGIN}/papi/me`, { headers: { cookie: sessionCookie } }));
  assert.ok(user);
  assert.equal(user.provider, "email");
  assert.equal(user.provider_id, await emailKey(env, normalized));
  assert.equal(user.tokens, null);
  assert.match(user.tag, /^Rider [0-9A-F]{4}$/);

  // 4. Token is single-use: replaying the same magic link fails
  const replayRes = await handleEmailCallback(env, new Request(magicUrl), { now: new Date(t0.getTime() + 120_000) });
  assert.equal(replayRes.status, 302);
  assert.match(replayRes.headers.get("location") ?? "", /^\/my\/\?error=/);
  assert.equal(cookiePairFrom(replayRes, SESSION_COOKIE), null);

  // 5. Signing in again with the same email (different casing) returns the same account and tag
  const start2 = await handleEmailStart(env, makeStartRequest({ email: normalized }), { fetchImpl: resend.fetchImpl, now: new Date(t0.getTime() + 180_000) });
  assert.equal(start2.status, 200);
  const magicUrl2 = extractMagicUrl(resend.calls[1].body.text);
  const cb2 = await handleEmailCallback(env, new Request(magicUrl2), { now: new Date(t0.getTime() + 200_000) });
  assert.equal(cb2.status, 302);
  assert.equal(cb2.headers.get("location"), "/my/");
  const sessionCookie2 = cookiePairFrom(cb2, SESSION_COOKIE)!;
  const user2 = await sessionUser(env, new Request(`${ORIGIN}/papi/me`, { headers: { cookie: sessionCookie2 } }));
  assert.ok(user2);
  assert.equal(user2.id, user.id);
  assert.equal(user2.tag, user.tag);
});

test("expired magic-link token is rejected and deleted", async () => {
  const { db, d1 } = testDb();
  const env = makeEnv(d1);
  const resend = mockResend(200);
  const t0 = new Date("2026-12-11T12:00:00Z");

  const startRes = await handleEmailStart(env, makeStartRequest({ email: "late@example.com" }), { fetchImpl: resend.fetchImpl, now: t0 });
  assert.equal(startRes.status, 200);
  const magicUrl = extractMagicUrl(resend.calls[0].body.text);

  const expiredAt = new Date(t0.getTime() + MAGIC_LINK_TTL_MS + 1000);
  const cbRes = await handleEmailCallback(env, new Request(magicUrl), { now: expiredAt });
  assert.equal(cbRes.status, 302);
  const loc = decodeURIComponent(cbRes.headers.get("location") ?? "");
  assert.match(loc, /expired/i);
  assert.equal(cookiePairFrom(cbRes, SESSION_COOKIE), null);
  assert.equal(cbRes.headers.get("cache-control"), "no-store");

  const remaining = db.prepare("SELECT COUNT(*) AS n FROM email_tokens").get() as { n: number };
  assert.equal(remaining.n, 0);
});

test("blocked email user is rejected on callback without setting a session", async () => {
  const { db, d1 } = testDb();
  const env = makeEnv(d1);
  const resend = mockResend(200);
  const email = "blocked@example.com";
  const hash = await emailKey(env, email);
  const t0 = new Date("2026-12-11T12:00:00Z");

  db.prepare(
    "INSERT INTO users (provider, provider_id, tag, tokens, blocked, created_at, last_seen) VALUES ('email', ?, 'Rider B10C', NULL, 1, ?, ?)",
  ).run(hash, t0.toISOString(), t0.toISOString());

  const startRes = await handleEmailStart(env, makeStartRequest({ email }), { fetchImpl: resend.fetchImpl, now: t0 });
  assert.equal(startRes.status, 200);
  const magicUrl = extractMagicUrl(resend.calls[0].body.text);

  const cbRes = await handleEmailCallback(env, new Request(magicUrl), { now: new Date(t0.getTime() + 10_000) });
  assert.equal(cbRes.status, 302);
  assert.match(cbRes.headers.get("location") ?? "", /^\/my\/\?error=/);
  assert.equal(cookiePairFrom(cbRes, SESSION_COOKIE), null);
});

test("rate limit enforces max 5 tokens per email per 60 minutes and prunes old expired tokens on insert", async () => {
  const { db, d1 } = testDb();
  const env = makeEnv(d1);
  const resend = mockResend(200);
  const t0 = new Date("2026-12-11T12:00:00Z");

  for (let i = 0; i < RATE_LIMIT_MAX; i++) {
    const res = await handleEmailStart(env, makeStartRequest({ email: "spam@example.com" }), {
      fetchImpl: resend.fetchImpl,
      now: new Date(t0.getTime() + i * 1000),
    });
    assert.equal(res.status, 200, `attempt ${i + 1} should succeed`);
  }

  // 6th request within 60 minutes (even after the 15-minute token expiry!) is rate-limited
  const limited = await handleEmailStart(env, makeStartRequest({ email: "SPAM@example.com" }), {
    fetchImpl: resend.fetchImpl,
    now: new Date(t0.getTime() + 20 * 60_000),
  });
  assert.equal(limited.status, 429);
  assert.equal(resend.calls.length, RATE_LIMIT_MAX);

  // Another email address is unaffected
  const other = await handleEmailStart(env, makeStartRequest({ email: "other@example.com" }), {
    fetchImpl: resend.fetchImpl,
    now: new Date(t0.getTime() + 20 * 60_000),
  });
  assert.equal(other.status, 200);

  // After 60 minutes pass from t0, spam@example.com can request again and its 5 old expired tokens are pruned
  // (other@example.com's token from t0+20m is still inside its 60-minute rate-limit window, so 2 rows remain)
  const afterWindow = new Date(t0.getTime() + RATE_LIMIT_WINDOW_MS + 60_000);
  const okAgain = await handleEmailStart(env, makeStartRequest({ email: "spam@example.com" }), {
    fetchImpl: resend.fetchImpl,
    now: afterWindow,
  });
  assert.equal(okAgain.status, 200);
  const spamHash = await emailKey(env, "spam@example.com");
  const spamRows = db.prepare("SELECT COUNT(*) AS n FROM email_tokens WHERE email_hash = ?").get(spamHash) as { n: number };
  assert.equal(spamRows.n, 1, "expired tokens outside the 60-minute window should be pruned on insert");
  const totalRows = db.prepare("SELECT COUNT(*) AS n FROM email_tokens").get() as { n: number };
  assert.equal(totalRows.n, 2, "other email's token within its 60-minute window stays until its window expires");
});

test("CSRF protection rejects cross-site and missing-Origin POSTs with 403", async () => {
  const { d1 } = testDb();
  const env = makeEnv(d1);
  const resend = mockResend(200);

  const crossSite = await handleEmailStart(env, makeStartRequest({ email: "a@example.com" }, { origin: "https://evil.example" }), { fetchImpl: resend.fetchImpl });
  assert.equal(crossSite.status, 403);

  const noOrigin = await handleEmailStart(env, makeStartRequest({ email: "a@example.com" }, { origin: null }), { fetchImpl: resend.fetchImpl });
  assert.equal(noOrigin.status, 403);
  assert.equal(resend.calls.length, 0);
});

test("invalid input, missing config, missing token, and Resend failure return clean errors", async () => {
  const { db, d1 } = testDb();

  // Bad JSON / bad email -> 400
  const badJson = await handleEmailStart(makeEnv(d1), makeStartRequest("{bad json"));
  assert.equal(badJson.status, 400);
  const badEmail = await handleEmailStart(makeEnv(d1), makeStartRequest({ email: "nope" }));
  assert.equal(badEmail.status, 400);

  // Missing config on non-localhost (even with DEV_NO_AUTH=1) -> 503
  const unconfigured = await handleEmailStart(
    makeEnv(d1, { RESEND_API_KEY: undefined, AUTH_SECRET: undefined, DEV_NO_AUTH: "1" }),
    makeStartRequest({ email: "a@example.com" }),
  );
  assert.equal(unconfigured.status, 503);

  // Resend API error -> 502 and deletes the unused token
  const failingResend = mockResend(500);
  const failedSend = await handleEmailStart(makeEnv(d1), makeStartRequest({ email: "a@example.com" }), { fetchImpl: failingResend.fetchImpl });
  assert.equal(failedSend.status, 502);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM email_tokens").get() as { n: number }).n, 0);

  // Missing token on callback -> 302 to /my/?error=...
  const missingToken = await handleEmailCallback(makeEnv(d1), new Request(`${ORIGIN}/auth/email/callback`));
  assert.equal(missingToken.status, 302);
  assert.match(missingToken.headers.get("location") ?? "", /^\/my\/\?error=/);
  assert.equal(missingToken.headers.get("cache-control"), "no-store");
});

test("local dev mode returns devLink using dev-secret fallback and completes sign-in", async () => {
  const { d1 } = testDb();
  const env = makeEnv(d1, {
    RESEND_API_KEY: undefined,
    AUTH_SECRET: undefined,
    STRAVA_CLIENT_SECRET: undefined,
    DEV_NO_AUTH: "1",
  });
  const localUrl = "http://localhost:8788/auth/email/start";
  const t0 = new Date("2026-12-11T12:00:00Z");

  const startRes = await handleEmailStart(env, makeStartRequest({ email: "local@example.com" }, { url: localUrl }), { now: t0 });
  assert.equal(startRes.status, 200);
  const body = (await startRes.json()) as any;
  assert.equal(body.ok, true);
  assert.equal(body.message, "Local dev: open the sign-in link below.");
  assert.match(body.devLink, /^http:\/\/localhost:8788\/auth\/email\/callback\?token=/);

  const cbRes = await handleEmailCallback(env, new Request(body.devLink), { now: new Date(t0.getTime() + 5000) });
  assert.equal(cbRes.status, 302);
  assert.equal(cbRes.headers.get("location"), "/my/");
  const sessionCookie = cookiePairFrom(cbRes, SESSION_COOKIE);
  assert.ok(sessionCookie);

  const user = await sessionUser(env, new Request("http://localhost:8788/papi/me", { headers: { cookie: sessionCookie } }));
  assert.ok(user);
  assert.equal(user.provider, "email");
  assert.equal(user.provider_id, await emailKey(env, "local@example.com", { allowDevFallback: true }));
});
