// Unit and HTTP handler tests for the Garmin Connect IQ compact plain-text feed.
process.env.TZ = "UTC";
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet } from "../functions/garmin/[routeId].ts";
import {
  formatGarminFeed,
  formatSpans,
  parseGarminQuery,
  sanitizeName,
  type GarminCategoryCode,
  type RouteDocument,
  type RoutePoi,
} from "../src/garmin.ts";
import { testDb } from "./d1.ts";

const WIN_START = 29_667_000;
const WIN_END = 29_680_000;
const NOW_IN_WIN = 29_667_500;

function sampleDoc(pois: RoutePoi[], hoursWindow: [number, number] | null = [WIN_START, WIN_END]): RouteDocument {
  return {
    routeId: "unbound-xl-2026",
    version: 7,
    ...(hoursWindow ? { hoursWindow } : {}),
    pois,
  };
}

// --- Wire format: header + stop lines --------------------------------------------------

test("formats header and sorted stop lines across all four categories", () => {
  const doc = sampleDoc([
    { id: "p3", name: "Bike Barn", category: "bike", routeMile: 210.24, detourM: 120.6, open: null },
    {
      id: "p1",
      name: "Alma Creamery",
      category: "food",
      routeMile: 111.76,
      detourM: 43.7,
      open: [[29_667_600, 29_668_500], [29_669_040, 29_669_940]],
    },
    { id: "p2", name: "City Park Tap", category: "water", routeMile: 111.8, detourM: 0, open: undefined },
    { id: "p4", name: "Prairie Inn", category: "lodging", routeMile: 155, detourM: 250.2, open: [] },
  ]);

  const feed = formatGarminFeed(doc, { lastMile: 356, nowMin: NOW_IN_WIN });
  const lines = feed.split("\n");
  assert.deepEqual(lines, [
    "v1|unbound-xl-2026|7|356.0",
    "F|111.8|44|Alma Creamery|29667600-29668500,29669040-29669940",
    "W|111.8|0|City Park Tap|U",
    "L|155.0|250|Prairie Inn|C",
    "B|210.2|121|Bike Barn|U",
  ]);
});

test("header lastMile falls back to max POI routeMile or 0.0 when null", () => {
  const doc = sampleDoc([
    { id: "a", name: "Start", category: "water", routeMile: 12.34, detourM: 5 },
    { id: "b", name: "Finish", category: "food", routeMile: 204.56, detourM: 10 },
  ]);
  assert.equal(formatGarminFeed(doc, { lastMile: null, nowMin: NOW_IN_WIN }).split("\n")[0], "v1|unbound-xl-2026|7|204.6");

  const empty = sampleDoc([]);
  assert.equal(formatGarminFeed(empty, { lastMile: null, nowMin: NOW_IN_WIN }), "v1|unbound-xl-2026|7|0.0");
});

// --- from mile slicing & limit clamping ------------------------------------------------

test("slices stops by fromMile and clamps limit to 1..30 (default 20)", () => {
  const pois: RoutePoi[] = Array.from({ length: 35 }, (_, i) => ({
    id: `p${String(i).padStart(2, "0")}`,
    name: `Stop ${i}`,
    category: "food",
    routeMile: i * 10,
    detourM: i,
    open: null,
  }));
  const doc = sampleDoc(pois);

  // Default limit = 20, from = 0
  const defLines = formatGarminFeed(doc, { nowMin: NOW_IN_WIN }).split("\n");
  assert.equal(defLines.length, 1 + 20);
  assert.ok(defLines[1].startsWith("F|0.0|"));
  assert.ok(defLines[20].startsWith("F|190.0|"));

  // Exact boundary inclusion on fromMile
  const sliced = formatGarminFeed(doc, { fromMile: 100, limit: 3, nowMin: NOW_IN_WIN }).split("\n");
  assert.equal(sliced.length, 1 + 3);
  assert.deepEqual(
    sliced.slice(1).map((l) => l.split("|")[1]),
    ["100.0", "110.0", "120.0"],
  );

  // Limit clamping: >30 clamped to 30, <=0 clamped to 1
  assert.equal(formatGarminFeed(doc, { limit: 100, nowMin: NOW_IN_WIN }).split("\n").length, 1 + 30);
  assert.equal(formatGarminFeed(doc, { limit: 0, nowMin: NOW_IN_WIN }).split("\n").length, 1 + 1);
  assert.equal(formatGarminFeed(doc, { limit: -5, nowMin: NOW_IN_WIN }).split("\n").length, 1 + 1);

  // Query parser clamping & defaults
  assert.equal(parseGarminQuery(new URLSearchParams("limit=99")).limit, 30);
  assert.equal(parseGarminQuery(new URLSearchParams("limit=0")).limit, 1);
  assert.equal(parseGarminQuery(new URLSearchParams("limit=-2")).limit, 1);
  assert.equal(parseGarminQuery(new URLSearchParams("limit=abc")).limit, 20);
  assert.equal(parseGarminQuery(new URLSearchParams("from=-10")).fromMile, 0);
  assert.equal(parseGarminQuery(new URLSearchParams("from=42.5")).fromMile, 42.5);
});

// --- Category filtering ----------------------------------------------------------------

test("filters categories via cat=FW (case-insensitive) and defaults to all FWLB", () => {
  const doc = sampleDoc([
    { id: "1", name: "Cafe", category: "food", routeMile: 10, detourM: 5 },
    { id: "2", name: "Fountain", category: "water", routeMile: 20, detourM: 5 },
    { id: "3", name: "Motel", category: "lodging", routeMile: 30, detourM: 5 },
    { id: "4", name: "Shop", category: "bike", routeMile: 40, detourM: 5 },
  ]);

  const fw = parseGarminQuery(new URLSearchParams("cat=FW"));
  const fwLines = formatGarminFeed(doc, { categories: fw.categories, nowMin: NOW_IN_WIN }).split("\n");
  assert.deepEqual(
    fwLines.slice(1).map((l) => l.split("|")[0]),
    ["F", "W"],
  );

  const lower = parseGarminQuery(new URLSearchParams("cat=fb"));
  assert.deepEqual([...lower.categories].sort(), ["B", "F"] as GarminCategoryCode[]);

  const all = parseGarminQuery(new URLSearchParams(""));
  assert.deepEqual([...all.categories].sort(), ["B", "F", "L", "W"] as GarminCategoryCode[]);
});

// --- Open spans, C vs U states ---------------------------------------------------------

test("filters open spans by end > nowMin and caps at 4 upcoming spans", () => {
  const spans: Array<[number, number]> = [
    [29_667_000, 29_667_400], // ended before now (excluded)
    [29_667_400, 29_667_500], // ends exactly at now (excluded: end > nowMin)
    [29_667_450, 29_667_900], // currently active (included #1)
    [29_668_100, 29_668_800], // upcoming #2
    [29_669_500, 29_670_200], // upcoming #3
    [29_671_000, 29_671_700], // upcoming #4
    [29_672_500, 29_673_200], // upcoming #5 (trimmed by maxSpans=4)
  ];
  const out = formatSpans(spans, [WIN_START, WIN_END], NOW_IN_WIN);
  assert.equal(out, "29667450-29667900,29668100-29668800,29669500-29670200,29671000-29671700");
});

test("distinguishes C (closed in window) vs U (unknown or outside hoursWindow)", () => {
  const win: [number, number] = [WIN_START, WIN_END];
  // Null/undefined open -> always U, even inside hoursWindow
  assert.equal(formatSpans(null, win, NOW_IN_WIN), "U");
  assert.equal(formatSpans(undefined, win, NOW_IN_WIN), "U");

  // Empty array or all-past spans inside hoursWindow -> C
  assert.equal(formatSpans([], win, NOW_IN_WIN), "C");
  assert.equal(formatSpans([], win, WIN_START), "C");
  assert.equal(formatSpans([[WIN_START, NOW_IN_WIN - 10]], win, NOW_IN_WIN), "C");

  // Empty array or all-past spans outside hoursWindow -> U
  assert.equal(formatSpans([], win, WIN_START - 1), "U");
  assert.equal(formatSpans([], win, WIN_END), "U");
  assert.equal(formatSpans([[WIN_START, WIN_START + 60]], win, WIN_END + 100), "U");

  // No hoursWindow on route -> U when no future spans
  assert.equal(formatSpans([], null, NOW_IN_WIN), "U");
  assert.equal(formatSpans([], undefined, NOW_IN_WIN), "U");
});

// --- Name sanitization & truncation ----------------------------------------------------

test("sanitizes pipes, newlines, whitespace and truncates name to 22 chars", () => {
  assert.equal(sanitizeName("  Joe's | Diner\r\n&   Grill  "), "Joe's Diner & Grill");
  assert.equal(sanitizeName("A|B|C\nD\rE"), "A B C D E");

  const truncated = sanitizeName("Council Grove Super Awesome General Store");
  assert.ok(truncated.length <= 22);
  assert.equal(truncated, "Council Grove Super Aw");

  // Trailing space at the 22-char boundary is trimmed
  const boundary = sanitizeName("123456789012345678901 2345");
  assert.equal(boundary, "123456789012345678901");
  assert.ok(!boundary.endsWith(" "));
});

// --- Payload size budget (< 3 KB for 20 stops) -----------------------------------------

test("20 worst-case stops stay comfortably under 3 KB for Edge 530 RAM", () => {
  const pois: RoutePoi[] = Array.from({ length: 20 }, (_, i) => ({
    id: `osm:node/${10000 + i}`,
    name: `Resupply Market Number ${i} Extra Long Name`,
    category: i % 2 === 0 ? "food" : "water",
    routeMile: 1000.5 + i * 17.3,
    detourM: 1250,
    open: [
      [29_667_600 + i * 10, 29_668_500 + i * 10],
      [29_669_040 + i * 10, 29_669_940 + i * 10],
      [29_670_480 + i * 10, 29_671_380 + i * 10],
      [29_671_920 + i * 10, 29_672_820 + i * 10],
      [29_673_360 + i * 10, 29_674_260 + i * 10],
    ],
  }));
  const feed = formatGarminFeed(sampleDoc(pois), { lastMile: 2745.2, nowMin: NOW_IN_WIN, limit: 20 });
  const bytes = Buffer.byteLength(feed, "utf8");
  assert.ok(bytes < 3072, `expected payload < 3072 bytes, got ${bytes}`);

  const lines = feed.split("\n");
  assert.equal(lines.length, 21);
  for (const stopLine of lines.slice(1)) {
    const parts = stopLine.split("|");
    assert.equal(parts.length, 5);
    assert.ok(parts[3].length <= 22);
    assert.equal(parts[4].split(",").length, 4);
  }
});

// --- HTTP handler with mock D1 ---------------------------------------------------------

async function callHandler(d1: D1Database, routeId: string, query = "") {
  const url = `https://pietown.bike/garmin/${encodeURIComponent(routeId)}${query}`;
  return (await onRequestGet({
    env: { DB: d1 },
    params: { routeId },
    request: new Request(url),
  } as any)) as Response;
}

test("GET /garmin/<routeId> serves latest version with headers and query filters", async () => {
  const { db, d1 } = testDb();
  db.exec(`INSERT INTO routes (id, name, race_start, race_days, current_version, changed_since)
           VALUES ('unbound-xl-2026', 'Unbound XL', '2026-05-29', 3, 2, 0)`);

  const v1Body = JSON.stringify({
    routeId: "unbound-xl-2026",
    version: 1,
    hoursWindow: [WIN_START, WIN_END],
    pois: [{ id: "old", name: "Old Stop", category: "food", routeMile: 5, detourM: 10, open: null }],
  });
  const v2Body = JSON.stringify({
    routeId: "unbound-xl-2026",
    version: 2,
    hoursWindow: [WIN_START, WIN_END],
    pois: [
      { id: "a", name: "Early Cafe", category: "food", routeMile: 10.2, detourM: 20, open: [[29_667_600, 29_668_500]] },
      { id: "b", name: "Mid | Water\nTap", category: "water", routeMile: 52.44, detourM: 15.6, open: null },
      { id: "c", name: "Bike Fix", category: "bike", routeMile: 60.0, detourM: 80, open: [] },
      { id: "d", name: "Closed Store", category: "food", routeMile: 85.0, detourM: 44, open: [] },
    ],
  });

  const insert = db.prepare(
    `INSERT INTO route_versions (route_id, version, generated_at, body, bytes, sha256, published_by, stops, last_mile)
     VALUES (?, ?, '2026-05-01T00:00:00Z', ?, ?, 'deadbeef', 'test', ?, ?)`,
  );
  insert.run("unbound-xl-2026", 1, v1Body, v1Body.length, 1, 5);
  insert.run("unbound-xl-2026", 2, v2Body, v2Body.length, 4, 356);

  const res = await callHandler(d1, "unbound-xl-2026", `?from=50&limit=10&cat=FW&now=${NOW_IN_WIN}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");

  const body = await res.text();
  assert.deepEqual(body.split("\n"), [
    "v1|unbound-xl-2026|2|356.0",
    "W|52.4|16|Mid Water Tap|U",
    "F|85.0|44|Closed Store|C",
  ]);
});

test("GET /garmin/<routeId> returns 404 plain text for invalid or unpublished routeId", async () => {
  const { d1 } = testDb();

  for (const badId of ["", "BadUpper", "bad_underscore", "../etc", "-leading-dash"]) {
    const res = await callHandler(d1, badId);
    assert.equal(res.status, 404, `expected 404 for ${badId}`);
    assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  }

  const missing = await callHandler(d1, "not-published-yet");
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await missing.text(), "Not found");
});

test("formatGarminFeed supports GPS lat/lon snapping and optional coords=1", () => {
  const doc = sampleDoc([
    { id: "p1", name: "Start Cafe", category: "food", routeMile: 1.7, lat: 40.6253, lon: -105.1342, detourM: 50, open: null },
    { id: "p2", name: "Mid Store", category: "food", routeMile: 56.6, lat: 40.7311, lon: -106.2836, detourM: 60, open: null },
    { id: "p3", name: "End Diner", category: "food", routeMile: 126.8, lat: 40.485, lon: -106.8317, detourM: 20, open: null },
  ]);

  // Rider is near Mid Store (mile 56.6) with no explicit fromMile -> server snaps to 56.1 and appends lat/lon
  const snapped = formatGarminFeed(doc, { lat: 40.73, lon: -106.28, includeCoords: true, nowMin: NOW_IN_WIN }).split("\n");
  assert.equal(snapped.length, 3);
  assert.equal(snapped[1], "F|56.6|60|Mid Store|U|40.7311|-106.2836");
  assert.equal(snapped[2], "F|126.8|20|End Diner|U|40.4850|-106.8317");

  // Rider is far away (>25 mi) -> keeps fromMile=0 but includes coordinates so device shows real GPS distance
  const farAway = formatGarminFeed(doc, { lat: 39.74, lon: -104.99, includeCoords: true, nowMin: NOW_IN_WIN }).split("\n");
  assert.equal(farAway.length, 4);
  assert.equal(farAway[1], "F|1.7|50|Start Cafe|U|40.6253|-105.1342");

  // Query parser reads lat/lon/coords cleanly
  const q = parseGarminQuery(new URLSearchParams("lat=40.73&lon=-106.28&coords=1&cat=FW"));
  assert.equal(q.lat, 40.73);
  assert.equal(q.lon, -106.28);
  assert.equal(q.includeCoords, true);
});
