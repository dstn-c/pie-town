// Tests for GET /papi/stops/lookup and tile-verified POST /papi/stops/suggest fallback.
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet as lookupGet, normalizeStopId, parseQueryCoords } from "../functions/papi/stops/lookup.ts";
import { onRequestPost as suggestPost } from "../functions/papi/stops/suggest.ts";
import { cellOf, TILE_FORMAT } from "../src/verify.ts";
import { testDb } from "./d1.ts";

const TZ = "America/Denver";
const LAT = 40.58;
const LON = -105.08;
const CELL = cellOf(LAT, LON);

const SAMPLE_TILE = JSON.stringify([
  [
    "n",
    11,
    LAT,
    LON,
    {
      amenity: "cafe",
      name: "Bean There",
      opening_hours: "Mo-Su 07:00-15:00",
      phone: "+1-970-555-0101",
      "contact:website": "https://beanthere.example.com",
      "addr:city": "Fort Collins",
    },
    6,
    TZ,
  ],
  [
    "w",
    12,
    40.59,
    -105.09,
    {
      tourism: "camp_site",
      name: "Lory SP",
      drinking_water: "yes",
      "contact:phone": "+1-970-555-0202",
      website: "cpw.state.co.us/lory",
      "addr:place": "Bellvue",
    },
    6,
    TZ,
  ],
  ["n", 13, 40.6, -105.1, { shop: "convenience", name: "Trail Store" }, 2, TZ],
]);

function mockAssets(tiles: Record<string, string> = { [CELL]: SAMPLE_TILE }) {
  const requested: string[] = [];
  const ASSETS = {
    fetch: async (input: RequestInfo | URL) => {
      const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
      requested.push(u.pathname);
      const m = new RegExp(`^/tiles/v${TILE_FORMAT}/(-?\\d+_-?\\d+)\\.json$`).exec(u.pathname);
      if (!m || !(m[1] in tiles)) return new Response("Not found", { status: 404 });
      return new Response(tiles[m[1]], { status: 200, headers: { "content-type": "application/json" } });
    },
  } as unknown as Fetcher;
  return { ASSETS, requested };
}

function seedUsers(db: ReturnType<typeof testDb>["db"]) {
  db.exec(`
    INSERT INTO users (id, provider, provider_id, tag, created_at, trusted) VALUES
      (1, 'strava', 'h1:1', 'Rider 0001', '2026-01-01T00:00:00Z', 0),
      (2, 'strava', 'h1:2', 'Rider 0002', '2026-01-01T00:00:00Z', 1);
  `);
}

const user = (id: number, trusted = 0) => ({
  id,
  provider: "strava",
  provider_id: `h1:${id}`,
  tag: `Rider 000${id}`,
  tokens: null,
  trusted,
});

async function callLookup(env: any, userId: number, query: string) {
  const r: Response = await lookupGet({
    env,
    data: { user: user(userId) },
    request: new Request(`https://pie-town.example/papi/stops/lookup${query}`),
  } as any);
  return { status: r.status, body: (await r.json()) as any };
}

async function callSuggest(env: any, u: ReturnType<typeof user>, query: string, payload: unknown) {
  const r: Response = await suggestPost({
    env,
    data: { user: u },
    request: new Request(`https://pie-town.example/papi/stops/suggest${query}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://pie-town.example" },
      body: JSON.stringify(payload),
    }),
  } as any);
  return { status: r.status, body: (await r.json()) as any };
}

test("normalizeStopId and parseQueryCoords handle pass suffixes and optional coords", () => {
  assert.equal(normalizeStopId(" osm:node/11#p2 "), "osm:node/11");
  assert.equal(normalizeStopId("osm:way/12#water#p3"), "osm:way/12#water");
  assert.equal(normalizeStopId("gpx:creek"), "gpx:creek");
  assert.equal(parseQueryCoords(null, null), null);
  assert.equal(parseQueryCoords("", ""), null);
  assert.equal(parseQueryCoords("40.5", null), "invalid");
  assert.equal(parseQueryCoords("91", "-105"), "invalid");
  assert.equal(parseQueryCoords("40.5", "abc"), "invalid");
  assert.deepEqual(parseQueryCoords("40.58", "-105.08"), { lat: 40.58, lon: -105.08 });
});

test("lookup returns D1 stop, pending status for user only, and optional tile tags", async () => {
  const { db, d1 } = testDb();
  seedUsers(db);
  db.exec(`
    INSERT INTO stops (id, name, category, lat, lon, tz, hours, hours_source, notes, closed, updated_at, updated_by)
    VALUES ('osm:node/11', 'Bean There', 'food', ${LAT}, ${LON}, '${TZ}', 'Mo-Su 06:00-14:00', 'phone_call', 'Great pie', 0, '2026-12-01T00:00:00Z', 'Rider #1');
    INSERT INTO suggestions (stop_id, user_id, fields, fingerprint, comment, status, created_at)
    VALUES
      ('osm:node/11', 1, '{"notes":"Cash only"}', 'fp1', 'Called', 'pending', '2026-12-02T00:00:00Z'),
      ('osm:node/11', 2, '{"notes":"Other"}', 'fp2', null, 'pending', '2026-12-02T00:00:00Z');
  `);
  const { ASSETS } = mockAssets();

  const r1 = await callLookup({ DB: d1, ASSETS }, 1, "?id=osm%3Anode%2F11");
  assert.equal(r1.status, 200);
  assert.equal(r1.body.inDb, true);
  assert.equal(r1.body.stop.hours, "Mo-Su 06:00-14:00");
  assert.equal(r1.body.phone, "+1-970-555-0101");
  assert.equal(r1.body.website, "https://beanthere.example.com");
  assert.equal(r1.body.town, "Fort Collins");
  assert.deepEqual(r1.body.pending.fields, { notes: "Cash only" });

  // Missing tile does not break an existing D1 lookup.
  const emptyAssets = mockAssets({}).ASSETS;
  const r2 = await callLookup({ DB: d1, ASSETS: emptyAssets }, 1, "?id=osm%3Anode%2F11");
  assert.equal(r2.status, 200);
  assert.equal(r2.body.inDb, true);
  assert.equal(r2.body.phone, null);

  // D1 stored phone takes precedence over the OSM tile phone tag.
  db.exec(`UPDATE stops SET phone = '+1-575-772-2700' WHERE id = 'osm:node/11';`);
  const r3 = await callLookup({ DB: d1, ASSETS }, 1, "?id=osm%3Anode%2F11");
  assert.equal(r3.status, 200);
  assert.equal(r3.body.stop.phone, "+1-575-772-2700");
  assert.equal(r3.body.phone, "+1-575-772-2700");
});

test("lookup verifies un-imported osm:* stop from tile and extracts contact tags", async () => {
  const { db, d1 } = testDb();
  seedUsers(db);
  const { ASSETS, requested } = mockAssets();

  const cafe = await callLookup({ DB: d1, ASSETS }, 1, `?id=${encodeURIComponent("osm:node/11#p2")}&lat=${LAT}&lon=${LON}`);
  assert.equal(cafe.status, 200);
  assert.equal(cafe.body.inDb, false);
  assert.equal(cafe.body.stop.id, "osm:node/11");
  assert.equal(cafe.body.stop.name, "Bean There");
  assert.equal(cafe.body.stop.hours, "Mo-Su 07:00-15:00");
  assert.equal(cafe.body.stop.hours_source, "osm");
  assert.equal(cafe.body.phone, "+1-970-555-0101");
  assert.equal(cafe.body.website, "https://beanthere.example.com");
  assert.equal(cafe.body.town, "Fort Collins");
  assert.equal(cafe.body.pending, null);
  assert.deepEqual(requested, [`/tiles/v${TILE_FORMAT}/${CELL}.json`]);

  const water = await callLookup({ DB: d1, ASSETS }, 1, `?id=${encodeURIComponent("osm:way/12#water")}&lat=40.59&lon=-105.09`);
  assert.equal(water.status, 200);
  assert.equal(water.body.inDb, false);
  assert.equal(water.body.stop.category, "water");
  assert.equal(water.body.stop.notes, "Campground water");
  assert.equal(water.body.phone, "+1-970-555-0202");
  assert.equal(water.body.website, "cpw.state.co.us/lory");
  assert.equal(water.body.town, "Bellvue");

  // Validation and not-found cases
  assert.equal((await callLookup({ DB: d1, ASSETS }, 1, "")).status, 400);
  assert.equal((await callLookup({ DB: d1, ASSETS }, 1, "?id=osm:node/11")).status, 404);
  assert.equal((await callLookup({ DB: d1, ASSETS }, 1, "?id=osm:node/11&lat=99&lon=-105")).status, 400);
  assert.equal((await callLookup({ DB: d1, ASSETS }, 1, `?id=osm:node/999&lat=${LAT}&lon=${LON}`)).status, 404);
  assert.equal((await callLookup({ DB: d1, ASSETS }, 1, `?id=gpx:creek&lat=${LAT}&lon=${LON}`)).status, 404);
});

test("suggest creates baseline D1 row from tile for un-imported osm:* stops", async () => {
  const { db, d1 } = testDb();
  seedUsers(db);
  const { ASSETS } = mockAssets();
  const env = { DB: d1, ASSETS };

  // Untrusted rider submits clean missing hours on un-imported store -> baseline inserted ('tile') + auto-moderated.
  const r1 = await callSuggest(env, user(1, 0), `?id=${encodeURIComponent("osm:node/13")}`, {
    hours: "Mo-Su 08:00-19:00",
    source: "phone_call",
    comment: "Called owner",
    lat: 40.6,
    lon: -105.1,
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.result, "applied");
  assert.equal(r1.body.reason, "automod");

  const stored1 = db.prepare("SELECT * FROM stops WHERE id = 'osm:node/13'").get() as any;
  assert.equal(stored1.name, "Trail Store");
  assert.equal(stored1.hours, "Mo-Su 08:00-19:00");

  // High-risk closure on un-imported stop still stays pending for a moderator.
  const rClose = await callSuggest(env, user(1, 0), `?id=${encodeURIComponent("osm:way/12#lodging")}`, {
    closed: true,
    lat: 40.59,
    lon: -105.09,
  });
  assert.equal(rClose.status, 200);
  assert.equal(rClose.body.result, "pending");
  const storedCamp = db.prepare("SELECT * FROM stops WHERE id = 'osm:way/12#lodging'").get() as any;
  assert.equal(storedCamp.closed, 0);

  // Trusted rider submits hours on un-imported cafe -> baseline inserted ('tile'), then immediately applied.
  const r2 = await callSuggest(env, user(2, 1), `?id=${encodeURIComponent("osm:node/11#p2")}`, {
    hours: "Mo-Su 06:30-16:00",
    notes: "Pie by noon",
    source: "phone_call",
    lat: LAT,
    lon: LON,
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.result, "applied");
  assert.equal(r2.body.stop.hours, "Mo-Su 06:30-16:00");
  assert.equal(r2.body.stop.notes, "Pie by noon");
  const change = db.prepare("SELECT * FROM changes WHERE stop_id = 'osm:node/11' ORDER BY seq DESC LIMIT 1").get() as any;
  assert.ok(change);

  // Spoofed/missing stops or missing lat/lon are rejected without writing to stops.
  assert.equal((await callSuggest(env, user(1, 0), "?id=osm:node/999", { notes: "x", lat: LAT, lon: LON })).status, 404);
  assert.equal((await callSuggest(env, user(1, 0), "?id=osm:way/12", { notes: "x", lat: 40.59, lon: -105.09 })).status, 400);
  assert.equal((await callSuggest(env, user(1, 0), "?id=gpx:unknown", { notes: "x", lat: LAT, lon: LON })).status, 404);
  assert.equal(db.prepare("SELECT * FROM stops WHERE id = 'osm:node/999'").get(), undefined);
});
