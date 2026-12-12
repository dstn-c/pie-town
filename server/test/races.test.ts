// Race holds: fixes to stops on a race route wait during the window; closures by moderators
// still apply; agreement pairs apply when the window ends.
import assert from "node:assert/strict";
import { test } from "node:test";
import { holdFor, releaseHolds } from "../src/races.ts";
import { decide, suggest } from "../src/suggest.ts";
import { testDb } from "./d1.ts";

function setup() {
  const { db, d1 } = testDb();
  const old = "2026-01-01T00:00:00.000Z";
  db.exec(`INSERT INTO routes (id, name) VALUES ('td', 'Tour Divide');
    INSERT INTO stops (id, name, category, lat, lon, tz, hours, closed, updated_at) VALUES
      ('osm:node/1', 'Pie-O-Neer', 'food', 34.3, -108.1, 'America/Denver', 'Th-Su 10:00-16:00', 0, '${old}'),
      ('osm:node/2', 'Elsewhere', 'food', 40.0, -105.0, 'America/Denver', NULL, 0, '${old}');
    INSERT INTO route_stops (route_id, poi_id, stop_id, route_mile) VALUES ('td', 'osm:node/1', 'osm:node/1', 2500);
    INSERT INTO users (id, provider, provider_id, created_at, tag, trusted) VALUES
      (1, 'strava', 'h1:a', '${old}', 'Rider AAAA', 1), (2, 'strava', 'h1:b', '${old}', 'Rider BBBB', 0), (3, 'strava', 'h1:c', '${old}', 'Rider CCCC', 0);
    INSERT INTO races (id, name, route_id, starts_at, ends_at, created_at) VALUES
      ('td-2027', 'Tour Divide', 'td', '2026-06-12T13:00:00.000Z', '2099-07-15T00:00:00.000Z', '${old}');`);
  return { db, env: { DB: d1 } as any };
}
const user = (db: any, id: number) => db.prepare("SELECT * FROM users WHERE id = ?").get(id);
const stop = (db: any, id: string) => db.prepare("SELECT * FROM stops WHERE id = ?").get(id);

test("holdFor finds the race only for stops on its route", async () => {
  const { env } = setup();
  assert.equal((await holdFor(env, "osm:node/1"))?.name, "Tour Divide");
  assert.equal(await holdFor(env, "osm:node/2"), null);
  assert.equal(await holdFor(env, "osm:node/1", new Date("2026-01-01")), null);
});

test("during a hold even trusted riders' fixes wait; elsewhere they apply", async () => {
  const { db, env } = setup();
  const held: any = await suggest(env, user(db, 1), stop(db, "osm:node/1"), { hours: "Mo-Su 08:00-18:00", hours_source: "phone_call" });
  assert.equal(held.result, "pending");
  assert.match(held.held.message, /Tour Divide/);
  assert.equal(stop(db, "osm:node/1").hours, "Th-Su 10:00-16:00");
  const free: any = await suggest(env, user(db, 1), stop(db, "osm:node/2"), { hours: "Mo-Su 08:00-18:00", hours_source: "phone_call" });
  assert.equal(free.result, "applied");
});

test("moderators can apply closures but not other fixes during a hold", async () => {
  const { db, env } = setup();
  const a: any = await suggest(env, user(db, 2), stop(db, "osm:node/1"), { hours: "Mo-Su 08:00-18:00", hours_source: "phone_call" });
  assert.equal((await decide(env, a.id, "approve", "mod")).status, 409);
  const c: any = await suggest(env, user(db, 3), stop(db, "osm:node/1"), { closed: true, notes: "Closed for good" });
  assert.equal((await decide(env, c.id, "approve", "mod")).status, 200);
  assert.equal(stop(db, "osm:node/1").closed, 1);
});

test("after the window, riders' agreed fixes apply and the race is released", async () => {
  const { db, env } = setup();
  for (const id of [2, 3]) await suggest(env, user(db, id), stop(db, "osm:node/1"), { hours: "Mo-Su 08:00-18:00", hours_source: "phone_call" });
  assert.equal(stop(db, "osm:node/1").hours, "Th-Su 10:00-16:00");
  db.exec("UPDATE races SET ends_at = '2026-07-15T00:00:00.000Z'");
  db.exec("UPDATE suggestions SET created_at = '2026-06-20T00:00:00.000Z'");
  assert.equal(await releaseHolds(env, new Date("2026-07-16")), 1);
  assert.equal(stop(db, "osm:node/1").hours, "Mo-Su 08:00-18:00");
  assert.ok((db.prepare("SELECT released_at FROM races").get() as any).released_at);
  assert.equal(await releaseHolds(env, new Date("2026-07-17")), 0);
});
