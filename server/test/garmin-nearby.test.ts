// Unit and HTTP handler tests for GET /garmin/nearby (v2 automatic GPS-nearby feed).
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet } from "../functions/garmin/nearby.ts";
import { cellOf } from "../src/fixes.ts";
import {
  angleDiffDeg,
  bearingDeg,
  expandStopSpans,
  formatNearbyFeed,
  haversineM,
  nearbyCells,
  parseNearbyQuery,
  selectNearbyStops,
  type NearbyStop,
  type TileRecord,
} from "../src/garmin-nearby.ts";
import { testDb } from "./d1.ts";

// Monday 2026-06-15 14:00 UTC = 08:00 MDT (America/Denver, UTC-6)
const MON_0800_MDT = Date.UTC(2026, 5, 15, 14, 0) / 60_000;

function mockR2(tiles: Record<string, TileRecord[]>): R2Bucket {
  const byKey = new Map<string, string>();
  for (const [cell, recs] of Object.entries(tiles)) {
    byKey.set(`v2/${cell}.json`, JSON.stringify(recs));
  }
  return {
    async get(key: string) {
      const text = byKey.get(key);
      if (text === undefined) return null;
      return { text: async () => text } as unknown as R2ObjectBody;
    },
  } as unknown as R2Bucket;
}

function mockAssets(tiles: Record<string, TileRecord[]>): Fetcher {
  const byPath = new Map<string, string>();
  for (const [cell, recs] of Object.entries(tiles)) {
    byPath.set(`/tiles/v2/${cell}.json`, JSON.stringify(recs));
  }
  return {
    async fetch(input: RequestInfo | URL) {
      const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
      const text = byPath.get(url.pathname);
      if (text === undefined) return new Response("Not found", { status: 404 });
      return new Response(text, { status: 200, headers: { "content-type": "application/json" } });
    },
  } as unknown as Fetcher;
}

async function callNearby(env: Record<string, unknown>, query: string): Promise<Response> {
  return (await onRequestGet({
    env,
    request: new Request(`https://pietown.bike/garmin/nearby${query}`),
  } as any)) as Response;
}

// --- Query parsing & 400 validation ----------------------------------------------------

test("GET /garmin/nearby returns 400 plain text on missing or invalid lat/lon", async () => {
  const env = {};
  for (const q of [
    "",
    "?lat=40.58",
    "?lon=-105.08",
    "?lat=&lon=-105.08",
    "?lat=abc&lon=-105.08",
    "?lat=40.58&lon=xyz",
    "?lat=90.1&lon=-105.08",
    "?lat=-90.1&lon=-105.08",
    "?lat=40.58&lon=180.1",
    "?lat=40.58&lon=-180.1",
    "?lat=NaN&lon=0",
    "?lat=Infinity&lon=0",
  ]) {
    const res = await callNearby(env, q);
    assert.equal(res.status, 400, `expected 400 for query ${q}`);
    assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  }
});

test("parseNearbyQuery applies defaults, clamping, and handles zero lat/lon/hdg", () => {
  const zero = parseNearbyQuery(new URLSearchParams("lat=0&lon=0&hdg=0"), MON_0800_MDT);
  assert.equal(zero.ok, true);
  if (!zero.ok) return;
  assert.equal(zero.query.lat, 0);
  assert.equal(zero.query.lon, 0);
  assert.equal(zero.query.hdg, 0);
  assert.equal(zero.query.radiusKm, 40);
  assert.equal(zero.query.limit, 16);
  assert.deepEqual([...zero.query.categories].sort(), ["F", "W"]);
  assert.equal(zero.query.nowMin, MON_0800_MDT);

  const clamped = parseNearbyQuery(
    new URLSearchParams("lat=40.585&lon=-105.084&hdg=360&radiusKm=999&limit=99&cat=fwlb&now=123456"),
  );
  assert.equal(clamped.ok, true);
  if (!clamped.ok) return;
  assert.equal(clamped.query.hdg, 0);
  assert.equal(clamped.query.radiusKm, 60);
  assert.equal(clamped.query.limit, 24);
  assert.deepEqual([...clamped.query.categories].sort(), ["B", "F", "L", "W"]);
  assert.equal(clamped.query.nowMin, 123456);

  const low = parseNearbyQuery(new URLSearchParams("lat=40&lon=-105&radiusKm=0.2&limit=0&hdg=-5"));
  assert.equal(low.ok, true);
  if (!low.ok) return;
  assert.equal(low.query.radiusKm, 1);
  assert.equal(low.query.limit, 1);
  assert.equal(low.query.hdg, null);
});

// --- Cell selection cap (<= 9 cells) ---------------------------------------------------

test("nearbyCells includes rider's own cell first and caps at 9 cells max", () => {
  const lat = 40.5853;
  const lon = -105.0844;
  const own = cellOf(lat, lon);

  const cells40 = nearbyCells(lat, lon, 40);
  assert.equal(cells40[0], own);
  assert.equal(cells40.length, 9);
  assert.equal(new Set(cells40).size, 9);

  const cells60 = nearbyCells(lat, lon, 60);
  assert.equal(cells60[0], own);
  assert.equal(cells60.length, 9);

  const cells1 = nearbyCells(40.625, -105.125, 1); // center of 162_-421, 1 km radius
  assert.deepEqual(cells1, [cellOf(40.625, -105.125)]);
});

// --- Geometry helpers ------------------------------------------------------------------

test("haversineM, bearingDeg, and angleDiffDeg compute accurate distances and compass angles", () => {
  // ~1 degree north is ~111.2 km, bearing 0°
  const northM = haversineM(40.0, -105.0, 41.0, -105.0);
  assert.ok(northM > 111_000 && northM < 111_400, `got ${northM}`);
  assert.ok(Math.abs(bearingDeg(40.0, -105.0, 41.0, -105.0) - 0) < 0.01);
  assert.ok(Math.abs(bearingDeg(40.0, -105.0, 39.0, -105.0) - 180) < 0.01);
  assert.ok(Math.abs(bearingDeg(40.0, -105.0, 40.0, -104.0) - 90) < 0.5);
  assert.ok(Math.abs(bearingDeg(40.0, -105.0, 40.0, -106.0) - 270) < 0.5);

  assert.equal(angleDiffDeg(10, 350), 20);
  assert.equal(angleDiffDeg(350, 10), 20);
  assert.equal(angleDiffDeg(0, 180), 180);
  assert.equal(angleDiffDeg(90, 195), 105);
});

// --- Full HTTP integration: R2 tiles + D1 fixes + live opening_hours expansion ---------

test("GET /garmin/nearby merges R2 tiles with D1 fixes (override, closed removal, non-OSM add), dedupes, and expands live hours", async () => {
  const lat = 40.5853;
  const lon = -105.0844;
  const ownCell = cellOf(lat, lon); // 162_-421

  const tileRecords: TileRecord[] = [
    // Overridden by D1 fix below (new name & new hours)
    ["n", 101, 40.5900, -105.0844, { name: "Old Market", shop: "supermarket", opening_hours: "Mo-Su 09:00-17:00" }, 5, "America/Denver"],
    // Marked closed in D1 -> must disappear
    ["n", 102, 40.5880, -105.0844, { name: "Shuttered Cafe", amenity: "cafe", opening_hours: "Mo-Su 07:00-18:00" }, 5, "America/Denver"],
    // Multi-category campground with drinking water -> W in cat=FW
    ["n", 103, 40.5950, -105.0844, { name: "Poudre Camp", tourism: "camp_site", drinking_water: "yes" }, 4, "America/Denver"],
    // Duplicate OSM pair within ~20 m: way has opening_hours, node does not -> dedupes to 1 stop keeping hours
    ["n", 104, 40.6000, -105.0844, { name: "Corner Cafe", amenity: "cafe" }, 2, "America/Denver"],
    ["w", 104, 40.6001, -105.0844, { name: "Corner Cafe", amenity: "cafe", opening_hours: "Sa 09:00-12:00" }, 6, "America/Denver"],
    // Sun-relative hours -> must be U (not C)
    ["n", 105, 40.6050, -105.0844, { name: "Park Fountain", amenity: "drinking_water", opening_hours: "sunrise-sunset" }, 3, "America/Denver"],
    // Unparseable hours -> U
    ["n", 106, 40.6100, -105.0844, { name: "Weird Hours Deli", amenity: "restaurant", opening_hours: "whenever we feel like it???" }, 3, "America/Denver"],
    // Lodging-only -> excluded when cat=FW
    ["n", 107, 40.5860, -105.0844, { name: "Mountain Motel", tourism: "motel" }, 3, "America/Denver"],
  ];

  const { db, d1 } = testDb();
  db.exec(`
    INSERT INTO stops (id, name, category, lat, lon, tz, hours, closed, updated_at) VALUES
      ('osm:node/101', 'Overland | Market\nCO Extra Long', 'food', 40.5900, -105.0844, 'America/Denver', 'Mo-Su 07:00-21:00', 0, '2026-06-14T00:00:00Z'),
      ('osm:node/102', 'Shuttered Cafe', 'food', 40.5880, -105.0844, 'America/Denver', NULL, 1, '2026-06-14T00:00:00Z'),
      ('gpx:spring-42', 'Horsetooth Spring', 'water', 40.5865, -105.0844, 'America/Denver', NULL, 0, '2026-06-14T00:00:00Z');
    INSERT INTO changes (stop_id, at, by, field, old, new) VALUES
      ('osm:node/101', '2026-06-14T00:00:00Z', 'Rider #1', 'hours', 'Mo-Su 09:00-17:00', 'Mo-Su 07:00-21:00'),
      ('osm:node/102', '2026-06-14T00:00:00Z', 'Rider #1', 'closed', '0', '1');
  `);

  const res = await callNearby(
    { TILES: mockR2({ [ownCell]: tileRecords }), DB: d1 },
    `?lat=${lat}&lon=${lon}&cat=FW&now=${MON_0800_MDT}`,
  );

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "public, max-age=180");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");

  const body = await res.text();
  const lines = body.split("\n");

  // Header line: v2|nearby|<lat3>|<lon3>
  assert.equal(lines[0], "v2|nearby|40.585|-105.084");

  // Expected UTC epoch-minute spans for Mo-Su 07:00-21:00 MDT over [Mon 14:00Z, Wed 14:00Z):
  //   Mon 08:00-21:00 MDT => Mon 14:00Z .. Tue 03:00Z
  //   Tue 07:00-21:00 MDT => Tue 13:00Z .. Wed 03:00Z
  //   Wed 07:00-08:00 MDT => Wed 13:00Z .. Wed 14:00Z
  const monStart = Date.UTC(2026, 5, 15, 14, 0) / 60_000;
  const monEnd = Date.UTC(2026, 5, 16, 3, 0) / 60_000;
  const tueStart = Date.UTC(2026, 5, 16, 13, 0) / 60_000;
  const tueEnd = Date.UTC(2026, 5, 17, 3, 0) / 60_000;
  const wedStart = Date.UTC(2026, 5, 17, 13, 0) / 60_000;
  const wedEnd = Date.UTC(2026, 5, 17, 14, 0) / 60_000;
  const expectedSpans = `${monStart}-${monEnd},${tueStart}-${tueEnd},${wedStart}-${wedEnd}`;

  assert.deepEqual(lines.slice(1), [
    "W|40.5865|-105.0844|Horsetooth Spring|U",
    `F|40.5900|-105.0844|Overland Market CO Ext|${expectedSpans}`,
    "W|40.5950|-105.0844|Poudre Camp|U",
    "F|40.6001|-105.0844|Corner Cafe|C",
    "W|40.6050|-105.0844|Park Fountain|U",
    "F|40.6100|-105.0844|Weird Hours Deli|U",
  ]);
});

test("GET /garmin/nearby falls back to ASSETS when R2 is absent and gracefully handles missing DB", async () => {
  const lat = 40.585;
  const lon = -105.084;
  const ownCell = cellOf(lat, lon);
  const assets = mockAssets({
    [ownCell]: [
      ["n", 1, 40.586, -105.084, { name: "Trailhead Tap", amenity: "drinking_water" }, 2, "America/Denver"],
    ],
  });

  const res = await callNearby({ ASSETS: assets }, `?lat=${lat}&lon=${lon}&now=${MON_0800_MDT}`);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.text()).split("\n"), [
    "v2|nearby|40.585|-105.084",
    "W|40.5860|-105.0840|Trailhead Tap|U",
  ]);
});

// --- Heading forward-hemisphere filter & sparse fallback -------------------------------

test("heading filter keeps forward +/-105 deg or <=2000m stops and falls back when sparse (<4)", () => {
  const originLat = 40.0;
  const originLon = -105.0;
  const makeStop = (id: string, dLat: number, dLon: number): NearbyStop => ({
    id,
    cat: "F",
    name: id,
    lat: originLat + dLat,
    lon: originLon + dLon,
    tz: "America/Denver",
    hours: null,
    tagCount: 1,
    fromFix: false,
  });

  const stops: NearbyStop[] = [
    makeStop("behind-close", -0.01, 0),    // ~1.1 km South (<= 2000 m -> KEPT!)
    makeStop("behind-far", -0.08, 0),      // ~8.9 km South (> 2000 m, 180° off -> EXCLUDED)
    makeStop("ahead-n", 0.04, 0),          // ~4.4 km North (0° -> KEPT)
    makeStop("ahead-ne", 0.05, 0.05),      // ~7.0 km NE (~37° -> KEPT)
    makeStop("ahead-e", 0.0, 0.06),        // ~5.1 km East (90° <= 105° -> KEPT)
    makeStop("behind-se", -0.04, 0.06),    // ~6.8 km SE (~131° > 105° -> EXCLUDED)
  ];

  // Heading North (0°): 4 stops qualify (behind-close, ahead-n, ahead-e, ahead-ne)
  const north = selectNearbyStops(stops, {
    lat: originLat,
    lon: originLon,
    hdg: 0,
    radiusKm: 40,
    limit: 16,
    categories: new Set(["F", "W"]),
    nowMin: MON_0800_MDT,
  });
  assert.deepEqual(
    north.map((s) => s.id),
    ["behind-close", "ahead-n", "ahead-e", "ahead-ne"],
  );

  // Sparse fallback: heading West (270°) has only 1 stop within 2 km -> < 4 forward stops,
  // so it falls back to nearest stops regardless of heading.
  const sparse = selectNearbyStops(
    [
      makeStop("behind-1", 0, 0.05),   // ~4.3 km East (behind West heading)
      makeStop("behind-2", 0, 0.08),   // ~6.8 km East
      makeStop("behind-3", 0, 0.12),   // ~10.2 km East
      makeStop("ahead-1", 0, -0.06),   // ~5.1 km West (ahead)
    ],
    {
      lat: originLat,
      lon: originLon,
      hdg: 270,
      radiusKm: 40,
      limit: 16,
      categories: new Set(["F", "W"]),
      nowMin: MON_0800_MDT,
    },
  );
  assert.equal(sparse.length, 4);
  assert.deepEqual(
    sparse.map((s) => s.id),
    ["behind-1", "ahead-1", "behind-2", "behind-3"],
  );
});

// --- Balanced Food + Water selection ---------------------------------------------------

test("balanced Food + Water selection prevents dense restaurants from crowding out water stops", () => {
  const originLat = 40.585;
  const originLon = -105.084;
  const stops: NearbyStop[] = [];

  // 20 close Food stops (0.5 km .. 10 km)
  for (let i = 0; i < 20; i++) {
    stops.push({
      id: `f-${i}`,
      cat: "F",
      name: `Cafe ${i}`,
      lat: originLat + (i + 1) * 0.004,
      lon: originLon,
      tz: "America/Denver",
      hours: null,
      tagCount: 1,
      fromFix: false,
    });
  }
  // 8 Water stops slightly farther (12 km .. 20 km)
  for (let i = 0; i < 8; i++) {
    stops.push({
      id: `w-${i}`,
      cat: "W",
      name: `Fountain ${i}`,
      lat: originLat + 0.11 + i * 0.01,
      lon: originLon,
      tz: "America/Denver",
      hours: null,
      tagCount: 1,
      fromFix: false,
    });
  }

  const picked = selectNearbyStops(stops, {
    lat: originLat,
    lon: originLon,
    hdg: null,
    radiusKm: 40,
    limit: 16,
    categories: new Set(["F", "W"]),
    nowMin: MON_0800_MDT,
  });

  assert.equal(picked.length, 16);
  const fCount = picked.filter((s) => s.cat === "F").length;
  const wCount = picked.filter((s) => s.cat === "W").length;
  assert.equal(fCount, 10);
  assert.equal(wCount, 6);

  // Final list is strictly sorted by distance ascending
  for (let i = 1; i < picked.length; i++) {
    assert.ok(picked[i - 1].distM <= picked[i].distM);
  }

  // Reverse imbalance: 4 Food stops + 20 Water stops -> fills all 16 slots (4 F + 12 W)
  const waterHeavy = selectNearbyStops(
    [...stops.filter((s) => s.cat === "F").slice(0, 4), ...stops.filter((s) => s.cat === "W"),
      ...Array.from({ length: 12 }, (_, i): NearbyStop => ({
        id: `w-extra-${i}`,
        cat: "W",
        name: `Tap ${i}`,
        lat: originLat + 0.2 + i * 0.005,
        lon: originLon,
        tz: "America/Denver",
        hours: null,
        tagCount: 1,
        fromFix: false,
      })),
    ],
    {
      lat: originLat,
      lon: originLon,
      hdg: null,
      radiusKm: 40,
      limit: 16,
      categories: new Set(["F", "W"]),
      nowMin: MON_0800_MDT,
    },
  );
  assert.equal(waterHeavy.length, 16);
  assert.equal(waterHeavy.filter((s) => s.cat === "F").length, 4);
  assert.equal(waterHeavy.filter((s) => s.cat === "W").length, 12);
});

// --- Payload size budget (< 3 KB) ------------------------------------------------------

test("16 and 24 worst-case stops stay comfortably under 3 KB for Edge 530 RAM", () => {
  // Split-shift hours produce 4 upcoming spans within 48 hours
  const splitHours = "Mo-Su 07:00-11:00, 13:00-19:00";

  for (const count of [16, 24]) {
    const stops: NearbyStop[] = Array.from({ length: count }, (_, i) => ({
      id: `osm:node/${50000 + i}`,
      cat: i % 3 === 0 ? "W" : "F",
      name: `Continental Divide Resupply Stop #${i} Extra Long Name`,
      lat: 40.5853 + i * 0.005,
      lon: -105.0844 - i * 0.005,
      tz: "America/Denver",
      hours: splitHours,
      tagCount: 5,
      fromFix: false,
    }));

    const feed = formatNearbyFeed(40.5853, -105.0844, stops, MON_0800_MDT);
    const bytes = Buffer.byteLength(feed, "utf8");
    assert.ok(bytes < 3072, `expected ${count}-stop payload < 3072 bytes, got ${bytes}`);

    const lines = feed.split("\n");
    assert.equal(lines.length, 1 + count);
    assert.equal(lines[0], "v2|nearby|40.585|-105.084");
    for (const line of lines.slice(1)) {
      const parts = line.split("|");
      assert.equal(parts.length, 5);
      assert.ok(parts[0] === "F" || parts[0] === "W");
      assert.match(parts[1], /^-?\d+\.\d{4}$/);
      assert.match(parts[2], /^-?\d+\.\d{4}$/);
      assert.ok(parts[3].length <= 22);
      assert.equal(parts[4].split(",").length, 4);
    }
  }
});

test("expandStopSpans returns 24/7 full window, C when closed all 48h, and U for invalid tz or null hours", () => {
  const open247 = expandStopSpans(
    { hours: "24/7", lat: 40.585, lon: -105.084, tz: "America/Denver" },
    MON_0800_MDT,
  );
  assert.equal(open247, `${MON_0800_MDT}-${MON_0800_MDT + 2880}`);

  const closed48h = expandStopSpans(
    { hours: "Sa 10:00-14:00", lat: 40.585, lon: -105.084, tz: "America/Denver" },
    MON_0800_MDT,
  );
  assert.equal(closed48h, "C");

  assert.equal(
    expandStopSpans({ hours: "24/7", lat: 40.585, lon: -105.084, tz: "Invalid/Zone" }, MON_0800_MDT),
    "U",
  );
  assert.equal(
    expandStopSpans({ hours: null, lat: 40.585, lon: -105.084, tz: "America/Denver" }, MON_0800_MDT),
    "U",
  );
});
