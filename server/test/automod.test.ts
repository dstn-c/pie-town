// Tests for risk-based auto-moderator, quality/spam filters, auto-trust promotion, and /api/settings.
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet as settingsGet, onRequestPatch as settingsPatch } from "../functions/api/settings.ts";
import { onRequestGet as sugGet } from "../functions/api/suggestions/index.ts";
import { hoursQualityIssues, notesQualityIssues, setAutomodEnabled } from "../src/automod.ts";
import { suggest } from "../src/suggest.ts";
import { testDb } from "./d1.ts";

test("hoursQualityIssues and notesQualityIssues catch glitches, URLs, profanity, and shouting", () => {
  assert.deepEqual(hoursQualityIssues("24/7"), []);
  assert.deepEqual(hoursQualityIssues("Mo-Fr 07:00-19:00; Sa 08:00-16:00"), []);
  assert.ok(hoursQualityIssues("Mo 08:00-17:00").some((x) => /1 day/.test(x)));
  assert.ok(hoursQualityIssues("Mo-Su 16:00-18:00").some((x) => /2 hours/.test(x)));
  assert.ok(hoursQualityIssues('"Great food!"').some((x) => /quoted/.test(x)));

  assert.deepEqual(notesQualityIssues("Cash only; good pie"), []);
  assert.ok(notesQualityIssues("Visit https://spam.example").some((x) => /link/.test(x)));
  assert.ok(notesQualityIssues("Check out bestdeals.com").some((x) => /link/.test(x)));
  assert.ok(notesQualityIssues("THIS PLACE IS TOTALLY AMAZING RIGHT NOW").some((x) => /uppercase/.test(x)));
  assert.ok(notesQualityIssues("this place is bullshit").some((x) => /spam\/profanity/.test(x)));
});

test("auto-mod applies clean additive fixes, holds high-risk edits, and respects /api/settings kill-switch", async () => {
  const { db, d1 } = testDb();
  const env = { DB: d1 } as any;
  const fresh = new Date().toISOString();
  const old = "2026-01-01T00:00:00Z";
  db.exec(`
    INSERT INTO users (id, provider, provider_id, tag, created_at, trusted, blocked) VALUES
      (1, 'email', 'e1:1', 'Rider 1111', '${fresh}', 0, 0),
      (2, 'email', 'e1:2', 'Rider 2222', '${old}',   0, 0);
    INSERT INTO stops (id, name, category, lat, lon, tz, hours, hours_source, hours_verified_at, notes, phone, closed, updated_at) VALUES
      ('osm:node/1', 'General Store', 'food', 40.0, -105.0, 'America/Denver', NULL, NULL, NULL, NULL, NULL, 0, 'x'),
      ('osm:node/2', 'Verified Cafe', 'food', 40.1, -105.0, 'America/Denver', 'Mo-Su 07:00-18:00', 'phone_call', '${fresh.slice(0, 10)}', 'Nice pie', '+1 575-772-2700', 0, 'x');
  `);
  const u1 = { id: 1, provider: "email", provider_id: "e1:1", tag: "Rider 1111", tokens: null, trusted: 0 };
  const u2 = { id: 2, provider: "email", provider_id: "e1:2", tag: "Rider 2222", tokens: null, trusted: 0 };
  const getStop = (id: string) => db.prepare("SELECT * FROM stops WHERE id = ?").get(id) as any;

  // 1. Clean additive hours + phone -> auto-applied immediately
  const r1 = await suggest(env, u1, getStop("osm:node/1"), {
    hours: "Mo-Sa 07:00-19:00; Su 08:00-17:00",
    phone: "+1 575-772-2700",
    source: "phone_call",
  });
  assert.equal(r1.result, "applied");
  assert.equal((r1 as any).reason, "automod");
  assert.equal(getStop("osm:node/1").hours, "Mo-Sa 07:00-19:00; Su 08:00-17:00");
  assert.equal(getStop("osm:node/1").phone, "+1 575-772-2700");

  // 2. Appears in /api/suggestions?status=auto with change_seq for one-click Undo
  const autoRes = (await sugGet({ env, request: new Request("https://pietown.bike/api/suggestions?status=auto") } as any)) as Response;
  const autoList = ((await autoRes.json()) as any).suggestions;
  assert.equal(autoList.length, 1);
  assert.equal(autoList[0].decided_by, "automod");
  assert.ok(autoList[0].change_seq > 0);

  // 3. Spam note with URL -> held pending
  const rSpam = await suggest(env, u1, getStop("osm:node/1"), { notes: "See http://buycheapbikes.com" });
  assert.equal(rSpam.result, "pending");

  // 4. Closure -> always held pending
  const rClose = await suggest(env, u2, getStop("osm:node/1"), { closed: true });
  assert.equal(rClose.result, "pending");

  // 5. Overwriting recently verified hours -> held pending
  const rOverwrite = await suggest(env, u2, getStop("osm:node/2"), { hours: "Mo-Su 09:00-17:00", source: "phone_call" });
  assert.equal(rOverwrite.result, "pending");

  // 6. Clearing existing hours -> held pending
  const rClear = await suggest(env, u2, getStop("osm:node/2"), { hours: null });
  assert.equal(rClear.result, "pending");

  // 7. Pausing auto-mod via /api/settings holds even clean additive fixes
  const pRes = (await settingsPatch({
    env,
    data: { user: "mod@example.com" },
    request: new Request("https://pietown.bike/api/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ automodEnabled: false }),
    }),
  } as any)) as Response;
  assert.equal(pRes.status, 200);
  const gRes = (await settingsGet({ env } as any)) as Response;
  assert.deepEqual(await gRes.json(), { automodEnabled: false });

  db.exec(`INSERT INTO stops (id, name, category, lat, lon, tz, closed, updated_at) VALUES ('osm:node/3', 'Cafe 3', 'food', 40.2, -105.0, 'America/Denver', 0, 'x');`);
  const rPaused = await suggest(env, u2, getStop("osm:node/3"), { hours: "Mo-Su 07:00-20:00", source: "phone_call" });
  assert.equal(rPaused.result, "pending");
  await setAutomodEnabled(env, true, "mod@example.com");
});

test("auto-trust promotes established riders after 5 distinct applied stops with 0 rejections", async () => {
  const { db, d1 } = testDb();
  const env = { DB: d1 } as any;
  const old = "2026-01-01T00:00:00Z";
  db.exec(`INSERT INTO users (id, provider, provider_id, tag, created_at, trusted, blocked) VALUES (10, 'strava', 'h1:10', 'Rider 9999', '${old}', 0, 0);`);
  const rider = { id: 10, provider: "strava", provider_id: "h1:10", tag: "Rider 9999", tokens: null, trusted: 0 };

  for (let i = 1; i <= 5; i++) {
    db.prepare(`INSERT INTO stops (id, name, category, lat, lon, tz, closed, updated_at) VALUES (?, ?, 'food', ?, -105.0, 'America/Denver', 0, 'x')`).run(`osm:node/${100 + i}`, `Stop ${i}`, 40 + i * 0.01);
    const s = db.prepare("SELECT * FROM stops WHERE id = ?").get(`osm:node/${100 + i}`) as any;
    const res = await suggest(env, rider, s, { hours: "Mo-Su 07:00-19:00", source: "phone_call" });
    assert.equal(res.result, "applied");
    const row = db.prepare("SELECT trusted FROM users WHERE id = 10").get() as { trusted: number };
    assert.equal(row.trusted, i < 5 ? 0 : 1);
  }
});
