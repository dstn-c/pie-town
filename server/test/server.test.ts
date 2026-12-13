// Node tests for the server's pure parts. Workers run in UTC; so do these.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { test } from "node:test";
import { _resetAccessKeys, verifyAccess } from "../src/access.ts";
import { checkHours } from "../src/hours.ts";
import { buildRouteFile, publicBase, sha256Hex, type RouteRow, type RouteStopRow } from "../src/publish.ts";
import { sqlFor } from "../scripts/seed.ts";

// --- Access tokens ---------------------------------------------------------------------
const TEAM = "pietown.cloudflareaccess.com";
const AUD = "aud-123";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256" };
const fakeFetch = (async () => new Response(JSON.stringify({ keys: [jwk] }))) as unknown as typeof fetch;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(payload: Record<string, unknown>, kid = "k1", key = privateKey): string {
  const head = b64({ alg: "RS256", kid, typ: "JWT" });
  const body = b64(payload);
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(key).toString("base64url");
  return `${head}.${body}.${sig}`;
}
const good = { aud: [AUD], iss: `https://${TEAM}`, exp: 2_000_000_000, email: "dustin@example.com" };

test("verifyAccess accepts a valid Access token", async () => {
  _resetAccessKeys();
  assert.deepEqual(await verifyAccess(token(good), TEAM, AUD, fakeFetch, 1_800_000_000), { email: "dustin@example.com" });
});

test("verifyAccess rejects missing, forged, expired and foreign tokens", async () => {
  _resetAccessKeys();
  const now = 1_800_000_000;
  await assert.rejects(verifyAccess(null, TEAM, AUD, fakeFetch, now), /not signed in/);
  await assert.rejects(verifyAccess("a.b", TEAM, AUD, fakeFetch, now), /malformed/);
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  await assert.rejects(verifyAccess(token(good, "k1", other), TEAM, AUD, fakeFetch, now), /bad signature/);
  await assert.rejects(verifyAccess(token(good, "k9"), TEAM, AUD, fakeFetch, now), /unknown signing key/);
  await assert.rejects(verifyAccess(token({ ...good, exp: now - 1 }), TEAM, AUD, fakeFetch, now), /expired/);
  await assert.rejects(verifyAccess(token({ ...good, aud: ["other"] }), TEAM, AUD, fakeFetch, now), /another application/);
  await assert.rejects(verifyAccess(token({ ...good, iss: "https://evil.cloudflareaccess.com" }), TEAM, AUD, fakeFetch, now), /another team/);
  // alg confusion: an unsigned token must not pass.
  const none = `${b64({ alg: "none", kid: "k1" })}.${b64(good)}.`;
  await assert.rejects(verifyAccess(none, TEAM, AUD, fakeFetch, now), /algorithm/);
});

// --- Hours checking ---------------------------------------------------------------------
const where = { lat: 40.8, lon: -105.6, tz: "America/Denver" };

test("checkHours is strict and suggests clean forms", () => {
  assert.deepEqual(checkHours("Mo-Sa 07:00-19:00; Su 08:00-17:00; PH off", where), { error: null, suggestion: null, normalized: "Mo-Sa 07:00-19:00; Su 08:00-17:00; PH off" });
  // Lowercase passes without warnings; it is stored tidied.
  assert.equal(checkHours("mo-su 12:00-20:00", where).normalized, "Mo-Su 12:00-20:00");
  const loose = checkHours("7am-9pm daily", where);
  assert.match(loose.error!, /24 hours/);
  assert.equal(loose.suggestion, "Mo-Su 07:00-21:00");
  const wrong = checkHours("Mon to Sat 7 till 7", where);
  assert.ok(wrong.error);
  assert.equal(wrong.suggestion, null); // "Mo-Sa 7-7" would be wrong, so no suggestion
  assert.ok(checkHours("nonsense", where).error);
});

// --- Publishing -------------------------------------------------------------------------
const route: RouteRow = { id: "fc-steamboat", name: "FC → SB", race_start: "2027-03-12", race_days: 3, current_version: 4, changed_since: 1 };
const stop = (o: Partial<RouteStopRow>): RouteStopRow => ({
  id: "osm:node/1", poi_id: "osm:node/1", name: "Store", category: "food", lat: 40.8, lon: -105.6, tz: "America/Denver",
  hours: null, hours_source: null, hours_verified_at: null, notes: null, phone: null, closed: 0, updated_at: "x", updated_by: null,
  route_mile: 10, detour_m: 50, ...o,
});

test("buildRouteFile: order, closed stops left out, spans across the DST change", async () => {
  const stops = [
    stop({ id: "b", poi_id: "b", name: "Later", route_mile: 20.456, hours: "Mo-Su 07:00-19:00", hours_source: "phone_call", phone: "+1 575-772-2700" }),
    stop({ id: "a", poi_id: "a", name: "Earlier", route_mile: 5 }),
    stop({ id: "c", poi_id: "c", name: "Gone", route_mile: 7, closed: 1 }),
    stop({ id: "b", poi_id: "b#p2", name: "Later", route_mile: 40, hours: "Mo-Su 07:00-19:00", hours_source: "phone_call", phone: "+1 575-772-2700" }),
  ];
  const built = buildRouteFile(route, stops, 5, "2026-12-09T00:00:00Z", "https://pie-town-routes.pages.dev/fc-steamboat/latest.json");
  const d = JSON.parse(built.body);
  assert.deepEqual(Object.keys(d), ["routeId", "version", "generatedAt", "timezoneStrategy", "hoursWindow", "updateUrl", "pois"]);
  assert.deepEqual(Object.keys(d.pois[0]).slice(0, 4), ["id", "routeMile", "detourM", "name"]);
  assert.deepEqual(d.pois.map((p: any) => p.id), ["a", "b", "b#p2"]);
  assert.equal(d.pois[1].routeMile, 20.46);
  assert.equal(d.pois[1].phone, "+1 575-772-2700");
  assert.equal("phone" in d.pois[0], false); // omitted when null to keep route JSON compact
  assert.equal(d.pois[0].open, null); // no hours
  assert.equal(d.pois[0].hoursSource, null);
  // 2027-03-14 is the spring-forward day: 07:00 MDT = 13:00Z; the day before, 07:00 MST = 14:00Z.
  const opens = d.pois[1].open.map(([s]: number[]) => new Date(s * 60_000).toISOString());
  assert.ok(opens.includes("2027-03-13T14:00:00.000Z"));
  assert.ok(opens.includes("2027-03-14T13:00:00.000Z"));
  assert.equal(built.expanded, 2);
});

test("publicBase strips Pages deployment prefixes and honours PUBLIC_BASE_URL", () => {
  assert.equal(publicBase("https://0e029fd8.pie-town-routes.pages.dev/api/x"), "https://pie-town-routes.pages.dev");
  assert.equal(publicBase("https://pie-town-routes.pages.dev/api/x"), "https://pie-town-routes.pages.dev");
  assert.equal(publicBase("https://x/api", "https://routes.example.com/"), "https://routes.example.com");
});

test("sha256Hex", async () => {
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

// --- Seeding ----------------------------------------------------------------------------
test("sqlFor keeps edited stops, replaces the route's stop list, starts at the file's version", () => {
  const sql = sqlFor({
    routeId: "fc-steamboat", version: 3, hoursWindow: [29946240, 30011760],
    pois: [
      { id: "osm:node/1", name: "O'Brien's", category: "food", lat: 1, lon: 2, routeMile: 1, detourM: 5, tz: "America/Denver", hours: null, hoursSource: null, hoursVerifiedAt: null, notes: null },
      { id: "osm:node/1#p2", name: "O'Brien's", category: "food", lat: 1, lon: 2, routeMile: 90, detourM: 5, tz: "America/Denver", hours: null, hoursSource: null, hoursVerifiedAt: null, notes: null },
    ],
  }, { now: "2026-12-09T00:00:00Z" });
  assert.match(sql, /'2026-12-09', 45, 3, 1\)/);
  assert.match(sql, /MAX\(routes\.current_version, excluded\.current_version\)/);
  assert.equal((sql.match(/INSERT INTO stops/g) || []).length, 1); // one stop, two passes
  assert.match(sql, /ON CONFLICT\(id\) DO NOTHING/);
  assert.equal((sql.match(/INSERT INTO route_stops/g) || []).length, 2);
  assert.match(sql, /'O''Brien''s'/);
  assert.throws(() => sqlFor({ routeId: "Bad; DROP", pois: [] }, { now: "x" }), /bad routeId/);
});

test("assembleRouteFile from fragments equals building from stops; Tour Divide-size assembly is cheap", async () => {
  const { buildFragment, windowOf } = await import("../src/fragments.ts");
  const { assembleRouteFile } = await import("../src/publish.ts");
  const stops = [stop({ id: "x", poi_id: "x", hours: "Mo-Su 07:00-19:00", hours_source: "osm" }), stop({ id: "y", poi_id: "y#p2", route_mile: 3 })];
  const w = windowOf(route).window;
  const rows = stops.map((s) => ({ poi_id: s.poi_id, route_mile: s.route_mile, detour_m: s.detour_m, json: buildFragment(s, w) }));
  const a = assembleRouteFile(route, rows, 5, "t", "https://h/fc-steamboat/latest.json");
  const b = buildRouteFile(route, stops, 5, "t", "https://h/fc-steamboat/latest.json").body;
  assert.equal(a, b);
  // 1,300 rows with ~600-byte fragments: assembly must stay well under Workers Free's 10 ms.
  const frag = rows[0].json;
  const many = Array.from({ length: 1300 }, (_, i) => ({ poi_id: `osm:node/${i}`, route_mile: i * 2.07, detour_m: 100, json: frag }));
  const t0 = performance.now();
  for (let k = 0; k < 5; k++) assembleRouteFile(route, many, 5, "t", "https://h/x/latest.json");
  const ms = (performance.now() - t0) / 5;
  console.log(`assembly of 1300 POIs: ${ms.toFixed(2)} ms`);
  assert.ok(ms < 8, `assembly took ${ms} ms`);
});

test("diffEntries: changed, added, removed, unchanged", async () => {
  const { diffEntries } = await import("../src/changes.ts");
  const prev = new Map<string, string | null>([["a", '{"id":"a","v":1}'], ["b", '{"id":"b"}'], ["c", '{"id":"c"}'], ["gone", null]]);
  const d = diffEntries(prev, [
    { id: "a", entry: '{"id":"a","v":2}' }, // changed
    { id: "b", entry: '{"id":"b"}' },       // same
    { id: "new", entry: '{"id":"new"}' },   // added
    { id: "gone", entry: '{"id":"gone"}' }, // re-added after removal
  ]);
  assert.deepEqual(d.upsert.map((e) => e.id), ["a", "new", "gone"]);
  assert.deepEqual(d.remove, ["c"]);
});

test("changesBody is valid JSON with entries embedded as-is", async () => {
  const { changesBody } = await import("../src/changes.ts");
  const body = changesBody(
    { routeId: "r", from: 3, to: 5, generatedAt: "t", timezoneStrategy: "per-poi", hoursWindow: [1, 2], updateUrl: "https://h/r/latest.json", count: 2 },
    ['{"id":"a","routeMile":1}'], ["b"],
  );
  const d = JSON.parse(body);
  assert.deepEqual(d.upsert, [{ id: "a", routeMile: 1 }]);
  assert.deepEqual(d.remove, ["b"]);
  assert.equal(d.count, 2);
  assert.deepEqual(d.hoursWindow, [1, 2]);
});

import { importStop, RESERVED_IDS, ROUTE_ID } from "../src/imports.ts";

test("importStop validates route-file POIs from the browser", () => {
  const ok = { id: "osm:node/42#p2", name: " Pie Town Café ", category: "food", lat: 34.3, lon: -108.1, tz: "America/Denver", hours: "Th-Su 08:00-16:00", notes: null, routeMile: 2290.5, detourM: 12 };
  const r = importStop(ok) as any;
  assert.equal(r.stopId, "osm:node/42");
  assert.equal(r.poiId, "osm:node/42#p2");
  assert.equal(r.name, "Pie Town Café");
  assert.match(importStop({ ...ok, id: "x'); DROP TABLE stops;--" }) as string, /bad id/);
  assert.match(importStop({ ...ok, category: "bar" }) as string, /category/);
  assert.match(importStop({ ...ok, lat: 91 }) as string, /position/);
  assert.match(importStop({ ...ok, tz: "../etc" }) as string, /time zone/);
  assert.match(importStop({ ...ok, hours: "x".repeat(501) }) as string, /hours/);
  assert.equal((importStop({ ...ok, id: "gpx:lone-spring", hours: "" }) as any).hours, null);
});

test("route ids", () => {
  assert.ok(ROUTE_ID.test("gdmbr-2027"));
  assert.ok(!ROUTE_ID.test("Tour Divide"));
  assert.ok(RESERVED_IDS.has("tiles") && RESERVED_IDS.has("admin"));
});

import { readFileSync } from "node:fs";
import { cellOf, indexTile, stopFromTile, TILE_DEG, TILE_FORMAT } from "../src/verify.ts";
import * as prepTiles from "../../tools/prep/src/tiles.ts";
import { parseRouteInput, riderRouteId } from "../src/imports.ts";
import { openTokens, sealTokens } from "../src/strava.ts";

test("server copy of classify.ts matches the prep tool's", () => {
  const strip = (s: string) => s.split("\n").filter((l) => !/^\/\/ (COPY|uses it)|import type \{ Category \}|export type Category/.test(l)).join("\n");
  assert.equal(strip(readFileSync(new URL("../src/classify.ts", import.meta.url), "utf8")), strip(readFileSync(new URL("../../tools/prep/src/classify.ts", import.meta.url), "utf8")));
  assert.equal(TILE_DEG, prepTiles.TILE_DEG);
  assert.equal(TILE_FORMAT, prepTiles.TILE_FORMAT);
  assert.equal(cellOf(40.58, -105.08), prepTiles.cellOf(40.58, -105.08));
});

test("stopFromTile builds riders' stops from the stop map only", () => {
  const tz = "America/Denver";
  const tile = indexTile(JSON.stringify([
    ["n", 11, 40.58, -105.08, { amenity: "cafe", name: "Bean There", opening_hours: " Mo-Su 07:00-15:00 " }, 4, tz],
    ["w", 12, 40.59, -105.09, { tourism: "camp_site", name: "Lory SP", drinking_water: "yes" }, 6, tz],
    ["n", 13, 40.6, -105.1, { natural: "spring" }, 1, tz],
  ]));
  const cell = cellOf(40.58, -105.08);
  const cafe = stopFromTile(tile, cell, { id: "osm:node/11", routeMile: 3.2, detourM: 40.4, name: "FREE BEER", hours: "24/7" } as any) as any;
  assert.deepEqual(
    { name: cafe.name, category: cafe.category, hours: cafe.hours, tz: cafe.tz, lat: cafe.lat, detourM: cafe.detourM, stopId: cafe.stopId },
    { name: "Bean There", category: "food", hours: "Mo-Su 07:00-15:00", tz, lat: 40.58, detourM: 40, stopId: "osm:node/11" },
  );
  const water = stopFromTile(tile, cell, { id: "osm:way/12#water#p2", routeMile: 9, detourM: 0 }) as any;
  assert.equal(water.category, "water");
  assert.equal(water.notes, "Campground water");
  assert.equal(water.stopId, "osm:way/12#water");
  assert.match(stopFromTile(tile, cell, { id: "osm:way/12", routeMile: 9, detourM: 0 }) as string, /category/, "multi-category needs a suffix");
  assert.match(stopFromTile(tile, cell, { id: "osm:node/11#water", routeMile: 9, detourM: 0 }) as string, /category/);
  assert.equal((stopFromTile(tile, cell, { id: "osm:node/13", routeMile: 1, detourM: 0 }) as any).name, "Spring");
  assert.match(stopFromTile(tile, cell, { id: "osm:node/99", routeMile: 1, detourM: 0 }) as string, /not in the stop map/);
  assert.match(stopFromTile(tile, "1_1", { id: "osm:node/11", routeMile: 1, detourM: 0 }) as string, /another map area/);
  assert.match(stopFromTile(tile, cell, { id: "gpx:creek", routeMile: 1, detourM: 0 }) as string, /bad id/);
  assert.match(stopFromTile(tile, cell, { id: "osm:node/11", routeMile: -1, detourM: 0 }) as string, /route mile/);
});

test("parseRouteInput and rider route ids", () => {
  assert.equal(typeof parseRouteInput({ name: "" }), "string");
  assert.equal(typeof parseRouteInput({ name: "x", raceStart: "June 1" }), "string");
  const ok = parseRouteInput({ name: " Great Divide ", raceDays: 30, track: [[40, -105], [41, -106]], lengthMi: 12.345 }) as any;
  assert.equal(ok.name, "Great Divide");
  assert.equal(ok.lengthMi, 12.3);
  const id = riderRouteId("Great Divide 2027 — Banff → Antelope Wells!");
  assert.match(id, /^great-divide-2027-banff-antelope-wells-[a-z2-9]{4}$/);
  assert.ok(ROUTE_ID.test(id));
  assert.notEqual(riderRouteId("x"), riderRouteId("x"));
});

test("Strava tokens are sealed with the client secret", async () => {
  const env = { STRAVA_CLIENT_SECRET: "s3cret" } as any;
  const t = { access: "a", refresh: "r", expiresAt: 123, scope: "read" };
  const sealed = await sealTokens(env, t);
  assert.ok(!sealed.includes("\"r\""));
  assert.deepEqual(await openTokens(env, sealed), t);
  await assert.rejects(openTokens({ STRAVA_CLIENT_SECRET: "other" } as any, sealed));
});

import { fingerprint, riderEdit } from "../src/suggest.ts";
import { columnValue, normalizePhone, validateEdit } from "../src/stop-edit.ts";

test("normalizePhone and validateEdit validate optional stop phone numbers", () => {
  assert.deepEqual(normalizePhone(null), { value: null });
  assert.deepEqual(normalizePhone("   "), { value: null });
  assert.deepEqual(normalizePhone("  +1 (575)  772-2700 "), { value: "+1 (575) 772-2700" });
  assert.deepEqual(normalizePhone("575-772-2700 x12"), { value: "575-772-2700 x12" });
  assert.match((normalizePhone("12345") as any).error, /at least 7 digits/);
  assert.match((normalizePhone("call ahead") as any).error, /valid phone/);
  assert.match((normalizePhone("+1 575-772-2700 <script>") as any).error, /valid phone/);
  assert.match((normalizePhone("1".repeat(41)) as any).error, /40 characters/);

  const s = { id: "osm:node/1", name: "Cafe", category: "food", lat: 40, lon: -105, tz: "America/Denver", hours: null, hours_source: null, hours_verified_at: null, notes: null, phone: null, closed: 0 } as any;
  assert.deepEqual(validateEdit(s, { phone: "+1 575-772-2700" }), { next: { phone: "+1 575-772-2700" } });
  assert.deepEqual(validateEdit(s, { phone: "" }), { next: { phone: null } });
  assert.match((validateEdit(s, { phone: 1234567 }) as any).error, /string or null/);
});

test("riderEdit: hours, notes, phone and closed only; source and date from the rider", () => {
  const stop = { id: "osm:node/1", name: "Cafe", category: "food", lat: 40, lon: -105, tz: "America/Denver", hours: null, hours_source: null, hours_verified_at: null, notes: null, phone: null, closed: 0 } as any;
  const r = riderEdit(stop, { hours: "Mo-Fr 08:00-17:00", source: "phone_call", name: "FREE BEER" }, "2026-12-09") as any;
  assert.deepEqual(r.next, { hours: "Mo-Fr 08:00-17:00", hours_source: "phone_call", hours_verified_at: "2026-12-09" });
  assert.deepEqual((riderEdit(stop, { phone: "575-772-2700" }, "2026-12-09") as any).next, { phone: "575-772-2700" });
  assert.match((riderEdit(stop, { phone: "bad" }, "2026-12-09") as any).error, /valid phone/);
  assert.match((riderEdit(stop, { hours: "8am-5pm" }, "2026-12-09") as any).error, /Hours not saved/);
  assert.match((riderEdit(stop, { hours: "Mo-Fr 08:00-17:00", source: "osm" }, "2026-12-09") as any).error, /source/);
  assert.match((riderEdit(stop, { closed: false }, "2026-12-09") as any).error, /Nothing to change/);
  assert.deepEqual((riderEdit(stop, { closed: true, comment: " boarded up " }, "x") as any), { next: { closed: 1 }, comment: "boarded up" });
});

test("fingerprints match the same content from different riders", async () => {
  assert.equal(await fingerprint("s", { notes: "Cash  ONLY" }), await fingerprint("s", { notes: "cash only" }));
  assert.equal(await fingerprint("s", { phone: "+1 (575) 772-2700" }), await fingerprint("s", { phone: "+1 575-772-2700" }));
  assert.equal(await fingerprint("s", { hours: "Mo 08:00-17:00", hours_source: "phone_call" }), await fingerprint("s", { hours: "Mo 08:00-17:00", hours_source: "rider_report" }));
  assert.notEqual(await fingerprint("s", { hours: "Mo 08:00-17:00" }), await fingerprint("t", { hours: "Mo 08:00-17:00" }));
  assert.notEqual(await fingerprint("s", { closed: 1 }), await fingerprint("s", { closed: 0 }));
});

test("columnValue restores closed as a number", () => {
  assert.equal(columnValue("closed", "1"), 1);
  assert.equal(columnValue("hours", null), null);
  assert.equal(columnValue("notes", "x"), "x");
});

import { athleteKey } from "../src/strava.ts";
import { newTag } from "../src/session.ts";

test("athlete ids are stored as a keyed hash; riders get a random tag", async () => {
  const env = { STRAVA_CLIENT_SECRET: "s3cret" } as any;
  const k = await athleteKey(env, "1234567");
  assert.match(k, /^h1:[0-9a-f]{64}$/);
  assert.equal(k, await athleteKey(env, "1234567"));
  assert.notEqual(k, await athleteKey(env, "1234568"));
  assert.notEqual(k, await athleteKey({ STRAVA_CLIENT_SECRET: "other" } as any, "1234567"));
  assert.ok(!k.includes("1234567"));
  assert.match(newTag(), /^Rider [0-9A-F]{4}$/);
});

import { secretMatches } from "../src/autopublish.ts";

test("cron secret check", () => {
  const s = "a".repeat(48);
  assert.ok(secretMatches(s, s));
  assert.ok(!secretMatches("b".repeat(48), s));
  assert.ok(!secretMatches(s.slice(1), s));
  assert.ok(!secretMatches(null, s));
  assert.ok(!secretMatches("short", "short"), "secrets under 32 chars are refused");
  assert.ok(!secretMatches(s, undefined));
});
