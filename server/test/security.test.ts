// Fixes from the 2026-12-10 security review.
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequest as apiGate } from "../functions/api/_middleware.ts";
import { dueRoutes } from "../src/autopublish.ts";
import { spend, DAILY } from "../src/budget.ts";
import { readCookie } from "../src/session.ts";
import { suggest } from "../src/suggest.ts";
import { testDb } from "./d1.ts";

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

test("moderator API refuses cross-site writes (CSRF) before anything else", async () => {
  const env = { DEV_NO_AUTH: "1" } as any;
  const call = (method: string, origin: string | null) => {
    const headers = new Headers(origin ? { origin } : {});
    let passed = false;
    const ctx: any = { request: new Request("http://localhost/api/routes", { method, headers }), env, data: {}, next: async () => { passed = true; return new Response("ok"); } };
    return Promise.resolve(apiGate(ctx)).then((r: Response) => ({ status: r.status, passed }));
  };
  assert.deepEqual(await call("POST", "https://evil.example"), { status: 403, passed: false });
  assert.deepEqual(await call("POST", null), { status: 403, passed: false }, "no Origin on a write: refused");
  assert.deepEqual(await call("PATCH", "http://localhost"), { status: 200, passed: true });
  assert.deepEqual(await call("GET", null), { status: 200, passed: true });
});

test("auto-publish never publishes a rider's route for the first time", async () => {
  const { db, d1 } = testDb();
  const now = new Date("2026-12-10T12:00:00Z");
  db.exec(`INSERT INTO users (provider, provider_id, tag, created_at) VALUES ('strava', 'h1:a', 'Rider AAAA', '2026-12-01T00:00:00Z');
    INSERT INTO stops (id, name, category, lat, lon, tz, closed, updated_at) VALUES ('osm:node/1', 'Store', 'food', 40, -105, 'America/Denver', 0, 'x');`);
  for (const [id, owner, version] of [["mod-route", null, 3], ["rider-new", 1, 0], ["rider-published", 1, 2]] as const) {
    db.prepare("INSERT INTO routes (id, name, race_days, current_version, changed_since, owner_id) VALUES (?, ?, 14, ?, 1, ?)").run(id, id, version, owner);
    db.prepare("INSERT INTO route_stops (route_id, poi_id, stop_id, route_mile, detour_m) VALUES (?, 'osm:node/1', 'osm:node/1', 1, 0)").run(id);
  }
  db.exec("UPDATE routes SET changed_at = '2026-12-10T10:00:00Z'");
  assert.deepEqual((await dueRoutes({ DB: d1 } as any, now)).sort(), ["mod-route", "rider-published"]);
  db.exec("UPDATE routes SET changed_at = '" + iso(new Date(now.getTime() - 5 * 60_000)) + "'");
  assert.deepEqual(await dueRoutes({ DB: d1 } as any, now), [], "quiet period");
});

test("two riders agreeing applies a fix only between accounts 3+ days old, and never closes a stop", async () => {
  const { db, d1 } = testDb();
  const env = { DB: d1 } as any;
  // Pause auto-mod so this test isolates the two-rider agreement rule directly.
  db.exec(`UPDATE site_settings SET value = '0' WHERE key = 'automod_enabled';`);
  db.exec(`INSERT INTO stops (id, name, category, lat, lon, tz, closed, updated_at) VALUES ('osm:node/1', 'Store', 'food', 40, -105, 'America/Denver', 0, 'x');`);
  const old = "2026-01-01T00:00:00Z", fresh = new Date().toISOString();
  const users = [[1, old], [2, old], [3, fresh], [4, fresh]] as const;
  for (const [id, at] of users) db.prepare("INSERT INTO users (id, provider, provider_id, tag, created_at) VALUES (?, 'strava', ?, ?, ?)").run(id, `h1:${id}`, `Rider 000${id}`, at);
  const u = (id: number) => ({ id, provider: "strava", provider_id: `h1:${id}`, tag: `Rider 000${id}`, tokens: null, trusted: 0 });
  const stop = () => db.prepare("SELECT * FROM stops WHERE id = 'osm:node/1'").get() as any;

  assert.equal((await suggest(env, u(3), stop(), { notes: "Cash only" })).result, "pending");
  assert.equal((await suggest(env, u(4), stop(), { notes: "cash  ONLY" })).result, "pending", "two fresh accounts can't agree");
  assert.equal((await suggest(env, u(1), stop(), { closed: true })).result, "pending");
  assert.equal((await suggest(env, u(2), stop(), { closed: true })).result, "pending", "closing always needs a moderator");
  const r = await suggest(env, u(2), stop(), { hours: "Mo-Fr 08:00-17:00" });
  assert.equal(r.result, "pending");
  const r2 = await suggest(env, u(1), stop(), { hours: "Mo-Fr 08:00-17:00" });
  assert.equal(r2.result, "applied");
  assert.equal(stop().hours, "Mo-Fr 08:00-17:00");
});

test("daily budgets", async () => {
  const { d1 } = testDb();
  const env = { DB: d1 } as any;
  let ok = 0;
  for (let i = 0; i < DAILY.route + 3; i++) if (await spend(env, 7, "route")) ok++;
  assert.equal(ok, DAILY.route);
  assert.ok(await spend(env, 8, "route"), "per rider");
  assert.ok(await spend(env, 7, "route", new Date(Date.now() + 86_400_000)), "resets the next day");
});

test("a malformed session cookie reads as signed out, not a crash", () => {
  const req = new Request("https://x/", { headers: { cookie: "pt_session=%E0%A4%A" } });
  assert.equal(readCookie(req, "pt_session"), null);
});
