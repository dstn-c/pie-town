// Tests for rider contribution milestones, personal stats, and GET /leaderboard.
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet as leaderboardGet } from "../functions/leaderboard.ts";
import { onRequestGet as meGet } from "../functions/papi/me.ts";
import { onRequestGet as sugGet, onRequestPost as sugPost } from "../functions/api/suggestions/index.ts";
import { leaderboard, riderStats, tierFor } from "../src/gamification.ts";
import { testDb } from "./d1.ts";

test("tierFor maps distinct stops fixed to milestones and next targets", () => {
  assert.equal(tierFor(0).tier.label, "New Scout");
  assert.equal(tierFor(0).nextTier?.label, "Scout");
  assert.equal(tierFor(0).remainingToNext, 1);

  assert.equal(tierFor(1).tier.label, "Scout");
  assert.equal(tierFor(1).nextTier?.label, "Resupply Hero");
  assert.equal(tierFor(1).remainingToNext, 4);

  assert.equal(tierFor(5).tier.label, "Resupply Hero");
  assert.equal(tierFor(14).tier.label, "Resupply Hero");
  assert.equal(tierFor(14).remainingToNext, 1);

  assert.equal(tierFor(15).tier.label, "Trail Angel");
  assert.equal(tierFor(50).tier.label, "Pie Town Legend");
  assert.equal(tierFor(50).nextTier, null);
  assert.equal(tierFor(50).remainingToNext, 0);
});

test("leaderboard and riderStats count only applied distinct stops, exclude blocked riders, and never leak user ids", async () => {
  const { db, d1 } = testDb();
  const env = { DB: d1 } as any;

  db.exec(`
    INSERT INTO users (id, provider, provider_id, tag, created_at, trusted, blocked) VALUES
      (1, 'strava', 'h1:1', 'Rider A111', '2026-01-01T00:00:00Z', 1, 0),
      (2, 'email',  'e1:2', 'Rider B222', '2026-01-02T00:00:00Z', 0, 0),
      (3, 'email',  'e1:3', 'Rider C333', '2026-01-03T00:00:00Z', 0, 1),
      (4, 'email',  'e1:4', 'Rider D444', '2026-01-04T00:00:00Z', 0, 0),
      (5, 'system', 'bot',  'Pie Town Bot', '2026-01-01T00:00:00Z', 1, 0);
    INSERT INTO stops (id, name, category, lat, lon, tz, closed, updated_at) VALUES
      ('osm:node/1', 'Stop 1', 'food', 40.0, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z'),
      ('osm:node/2', 'Stop 2', 'food', 40.1, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z'),
      ('osm:node/3', 'Stop 3', 'food', 40.2, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z'),
      ('osm:node/4', 'Stop 4', 'food', 40.3, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z'),
      ('osm:node/5', 'Stop 5', 'food', 40.4, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z'),
      ('osm:node/6', 'Stop 6', 'food', 40.5, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z');
    INSERT INTO suggestions (stop_id, user_id, fields, fingerprint, status, created_at, decided_at) VALUES
      -- Rider A111: 2 distinct stops applied (including 2 applied fixes on stop 1 -> still 2 distinct stops), 1 pending, 1 rejected
      ('osm:node/1', 1, '{"hours":"24/7"}', 'fp1', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:01:00Z'),
      ('osm:node/1', 1, '{"notes":"Cash"}', 'fp2', 'applied', '2026-02-02T00:00:00Z', '2026-02-02T00:01:00Z'),
      ('osm:node/2', 1, '{"hours":"24/7"}', 'fp3', 'applied', '2026-02-03T00:00:00Z', '2026-02-03T00:01:00Z'),
      ('osm:node/3', 1, '{"hours":"24/7"}', 'fp4', 'pending', '2026-02-04T00:00:00Z', NULL),
      ('osm:node/4', 1, '{"hours":"24/7"}', 'fp5', 'rejected', '2026-02-05T00:00:00Z', '2026-02-05T00:01:00Z'),
      -- Rider B222: 5 distinct stops applied -> rank #1 (Resupply Hero)
      ('osm:node/1', 2, '{"hours":"24/7"}', 'fp6', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      ('osm:node/2', 2, '{"hours":"24/7"}', 'fp7', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      ('osm:node/3', 2, '{"hours":"24/7"}', 'fp8', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      ('osm:node/4', 2, '{"hours":"24/7"}', 'fp9', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      ('osm:node/5', 2, '{"hours":"24/7"}', 'fp10', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      -- Rider C333 (blocked): excluded from leaderboard
      ('osm:node/6', 3, '{"hours":"24/7"}', 'fp11', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      -- System bot: excluded from leaderboard & totals
      ('osm:node/1', 5, '{"hours":"24/7"}', 'fp13', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      ('osm:node/6', 5, '{"hours":"24/7"}', 'fp14', 'applied', '2026-02-01T00:00:00Z', '2026-02-01T00:02:00Z'),
      -- Rider D444: only pending -> not ranked yet
      ('osm:node/6', 4, '{"notes":"Hi"}', 'fp12', 'pending', '2026-02-06T00:00:00Z', NULL);
  `);

  const board = await leaderboard(env, 15);
  assert.equal(board.leaders.length, 2);
  assert.equal(board.leaders[0].rank, 1);
  assert.equal(board.leaders[0].tag, "Rider B222");
  assert.equal(board.leaders[0].stopsFixed, 5);
  assert.equal(board.leaders[0].tier, "Resupply Hero");
  assert.equal(board.leaders[1].rank, 2);
  assert.equal(board.leaders[1].tag, "Rider A111");
  assert.equal(board.leaders[1].stopsFixed, 2);
  assert.equal(board.leaders[1].appliedFixes, 3);
  assert.equal(board.leaders[1].trusted, true);
  assert.equal("id" in board.leaders[0], false);

  const s1 = await riderStats(env, 1, true);
  assert.equal(s1.stopsFixed, 2);
  assert.equal(s1.appliedFixes, 3);
  assert.equal(s1.pendingFixes, 1);
  assert.equal(s1.rank, 2);
  assert.equal(s1.tier, "Scout");
  assert.equal(s1.nextTier, "Resupply Hero");
  assert.equal(s1.remainingToNext, 3);

  const s4 = await riderStats(env, 4, false);
  assert.equal(s4.stopsFixed, 0);
  assert.equal(s4.pendingFixes, 1);
  assert.equal(s4.rank, null);
  assert.equal(s4.tier, "New Scout");

  // HTTP endpoint checks
  const res = (await leaderboardGet({ env } as any)) as Response;
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=120");
  const body = (await res.json()) as any;
  assert.equal(body.leaders[0].tag, "Rider B222");
  assert.equal(body.totals.stopsFixed, 5);
  assert.equal(body.totals.contributors, 2);

  const meRes = (await meGet({
    env,
    data: { user: { id: 1, provider: "strava", provider_id: "h1:1", tag: "Rider A111", tokens: null, trusted: 1 } },
    request: new Request("https://pietown.bike/papi/me"),
  } as any)) as Response;
  assert.equal(meRes.status, 200);
  const meBody = (await meRes.json()) as any;
  assert.equal(meBody.stats.rank, 2);
  assert.equal(meBody.stats.stopsFixed, 2);
  assert.equal(meBody.user.trusted, true);
});

test("suggestions distinguish automated system imports from deleted rider accounts and never block system bot", async () => {
  const { db, d1 } = testDb();
  const env = { DB: d1 } as any;
  db.exec(`
    INSERT INTO users (id, provider, provider_id, tag, created_at, trusted, blocked) VALUES
      (4, 'system', 'hours-mcp', 'Pie Town Bot', '2026-01-01T00:00:00Z', 1, 0);
    INSERT INTO stops (id, name, category, lat, lon, tz, closed, updated_at) VALUES
      ('osm:node/10', 'Cafe A', 'food', 40.0, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z'),
      ('osm:node/11', 'Cafe B', 'food', 40.1, -105.0, 'America/Denver', 0, '2026-01-01T00:00:00Z');
    INSERT INTO suggestions (id, stop_id, user_id, fields, fingerprint, status, created_at) VALUES
      (1, 'osm:node/10', 4, '{"hours":"Mo-Su 07:00-19:00","hours_source":"community_sheet"}', 'fpA', 'pending', '2026-02-01T00:00:00Z'),
      (2, 'osm:node/11', NULL, '{"hours":"Mo-Su 08:00-18:00","hours_source":"phone_call"}', 'fpB', 'pending', '2026-02-01T00:00:00Z');
  `);

  const listRes = (await sugGet({ env, request: new Request("https://pietown.bike/api/suggestions?status=pending") } as any)) as Response;
  const list = ((await listRes.json()) as any).suggestions;
  assert.equal(list[0].user_provider, "system");
  assert.equal(list[0].user_name, "Pie Town Bot");
  assert.equal(list[1].user_provider, null);
  assert.equal(list[1].user_id, null);

  // Approving system suggestion attributes it to automated website import, and ignores block/trust flags
  await sugPost({
    env,
    data: { user: "mod@example.com" },
    request: new Request("https://pietown.bike/api/suggestions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 1, action: "approve", block: true }),
    }),
  } as any);
  const botRow = db.prepare("SELECT blocked FROM users WHERE id = 4").get() as { blocked: number };
  assert.equal(botRow.blocked, 0);
  const stopA = db.prepare("SELECT updated_by FROM stops WHERE id = 'osm:node/10'").get() as { updated_by: string };
  assert.match(stopA.updated_by, /from automated website import/);

  // Approving deleted-rider suggestion attributes it to deleted rider account
  await sugPost({
    env,
    data: { user: "mod@example.com" },
    request: new Request("https://pietown.bike/api/suggestions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 2, action: "approve" }),
    }),
  } as any);
  const stopB = db.prepare("SELECT updated_by FROM stops WHERE id = 'osm:node/11'").get() as { updated_by: string };
  assert.match(stopB.updated_by, /suggested by a deleted rider account/);
});
