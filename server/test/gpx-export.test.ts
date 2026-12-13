// Unit and HTTP handler tests for Enriched GPX 1.1 Waypoint Export (COROS DURA / Wahoo / Garmin Up Ahead).
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet } from "../functions/gpx/[routeId].ts";
import {
  buildRouteGpx,
  formatCompactHours,
  formatWaypointName,
  injectWaypointsIntoGpx,
  parseGpxQuery,
  selectWaypoints,
  waypointSym,
  xmlEsc,
  type GpxPoi,
} from "../src/gpx-export.ts";
import { testDb } from "./d1.ts";

// --- xmlEsc ----------------------------------------------------------------------------

test("xmlEsc escapes XML 1.0 entities and strips illegal control characters", () => {
  assert.equal(
    xmlEsc(`Casey's "Best" & <Fast> > All`),
    "Casey&apos;s &quot;Best&quot; &amp; &lt;Fast&gt; &gt; All",
  );
  // Null, bell, vertical tab, form feed, unit separator, U+FFFE stripped; tab/LF/CR kept
  assert.equal(xmlEsc("A\u0000B\u0007C\u000BD\u000CE\u001FF\uFFFEG\t\n\r!"), "ABCDEFG\t\n\r!");
});

// --- formatCompactHours ----------------------------------------------------------------

test("formatCompactHours turns common OSM opening_hours into <=14-char head-unit labels", () => {
  assert.equal(formatCompactHours("24/7"), "24/7");
  assert.equal(formatCompactHours("Mo-Su 00:00-24:00"), "24/7");
  assert.equal(formatCompactHours("Mo-Su 05:00-23:00"), "5a-11p");
  assert.equal(formatCompactHours("07:00-21:00"), "7a-9p");
  assert.equal(formatCompactHours("Mo-Su 07:30-13:30"), "7:30a-1:30p");
  assert.equal(formatCompactHours("00:00-12:00"), "12a-12p");
  assert.equal(formatCompactHours("Mo-Su 06:00-00:00"), "6a-12a");

  // Multi-rule strings: compact first open rule when <=14 chars, else `var hrs`
  assert.equal(formatCompactHours("Mo-Sa 07:00-20:00; Su 08:00-18:00"), "Mo-Sa 7a-8p");
  assert.equal(formatCompactHours("Su off; Mo-Sa 07:00-20:00"), "Mo-Sa 7a-8p");
  assert.equal(
    formatCompactHours("Mo,Tu,We,Th,Fr 07:30-19:30; Sa-Su 08:00-16:00"),
    "var hrs",
  );
  assert.equal(
    formatCompactHours("May-Sep Mo-Su 06:30-21:30; Oct-Apr Mo-Fr 08:00-17:00"),
    "var hrs",
  );

  // Empty / nullish
  assert.equal(formatCompactHours(null), "");
  assert.equal(formatCompactHours(undefined), "");
  assert.equal(formatCompactHours("   "), "");
});

// --- formatWaypointName & waypointSym --------------------------------------------------

test("formatWaypointName builds <=28-char labels with compact hours and category hints", () => {
  assert.equal(formatWaypointName("Casey's", "food", "Mo-Su 05:00-23:00"), "Casey's (5a-11p)");
  assert.equal(formatWaypointName("Ray's Mkt", "food", "07:00-21:00"), "Ray's Mkt (7a-9p)");

  // Water: appends (W) only when name doesn't mention water/spring/tap
  assert.equal(formatWaypointName("City Park", "water", null), "City Park (W)");
  assert.equal(formatWaypointName("City Park Tap", "water", null), "City Park Tap");
  assert.equal(formatWaypointName("Bear Spring", "water", null), "Bear Spring");
  assert.equal(formatWaypointName("Drinking Water", "water", null), "Drinking Water");

  // Bike: appends (Bike) only when name doesn't mention bike/bicycle/cycle
  assert.equal(formatWaypointName("Spoke Wrench", "bike", null), "Spoke Wrench (Bike)");
  assert.equal(formatWaypointName("Joe's Bike Shop", "bike", null), "Joe's Bike Shop");

  // Long names stay <= 28 chars while keeping compact hours intact
  const longFood = formatWaypointName("Council Grove Super Awesome General Store", "food", "Mo-Su 05:00-23:00");
  assert.ok(longFood.length <= 28, `expected <= 28 chars, got ${longFood.length}: ${longFood}`);
  assert.ok(longFood.endsWith("(5a-11p)"));

  const longMulti = formatWaypointName("Very Long Restaurant Name Here", "food", "Mo-Sa 07:30-20:30; Su off");
  assert.ok(longMulti.length <= 28, `expected <= 28 chars, got ${longMulti.length}: ${longMulti}`);
});

test("waypointSym maps categories to standard GPX symbols", () => {
  assert.equal(waypointSym("food"), "Food");
  assert.equal(waypointSym("water"), "Water Source");
  assert.equal(waypointSym("lodging"), "Lodging");
  assert.equal(waypointSym("bike"), "Bike Shop");
  assert.equal(waypointSym("other"), "Waypoint");
});

// --- selectWaypoints: dedupe, closed exclusion, 200-cap, prioritization ----------------

test("selectWaypoints deduplicates #p2/#p3 passes (keeping first pass) and excludes closed stops", () => {
  const pois: GpxPoi[] = [
    { id: "osm:node/1#p2", name: "Store", category: "food", lat: 38.4, lon: -96.2, routeMile: 90 },
    { id: "osm:node/1", name: "Store", category: "food", lat: 38.4, lon: -96.2, routeMile: 12 },
    { id: "osm:node/1#p3", name: "Store", category: "food", lat: 38.4, lon: -96.2, routeMile: 150 },
    { id: "osm:node/2", name: "Gone Cafe", category: "food", lat: 38.5, lon: -96.3, routeMile: 25, closed: true },
    { id: "osm:node/3", name: "Closed Num", category: "food", lat: 38.6, lon: -96.4, routeMile: 30, closed: 1 },
    { id: "osm:node/4", name: "Park Tap", category: "water", lat: 38.7, lon: -96.5, routeMile: 40 },
  ];

  const selected = selectWaypoints(pois);
  assert.deepEqual(
    selected.map((p) => [p.id, p.routeMile]),
    [
      ["osm:node/1", 12],
      ["osm:node/4", 40],
    ],
  );
});

test("selectWaypoints enforces <=200 cap and prioritizes food/water with hours > other food/water > bike > lodging while preserving mile order", () => {
  const pois: GpxPoi[] = [];
  // Build 260 stops across all priority tiers in interleaved route miles
  for (let i = 0; i < 60; i++) {
    pois.push({
      id: `lodging-${i}`,
      name: `Motel ${i}`,
      category: "lodging",
      lat: 38 + i * 0.01,
      lon: -96,
      routeMile: i * 4 + 0.1,
      hours: "24/7",
    });
  }
  for (let i = 0; i < 40; i++) {
    pois.push({
      id: `bike-${i}`,
      name: `Bike ${i}`,
      category: "bike",
      lat: 38 + i * 0.01,
      lon: -96.1,
      routeMile: i * 4 + 0.2,
    });
  }
  for (let i = 0; i < 60; i++) {
    pois.push({
      id: `water-nohrs-${i}`,
      name: `Spring ${i}`,
      category: "water",
      lat: 38 + i * 0.01,
      lon: -96.2,
      routeMile: i * 4 + 0.3,
    });
  }
  for (let i = 0; i < 50; i++) {
    pois.push({
      id: `food-hrs-${i}`,
      name: `Cafe ${i}`,
      category: "food",
      lat: 38 + i * 0.01,
      lon: -96.3,
      routeMile: i * 4 + 0.4,
      hours: "Mo-Su 07:00-21:00",
    });
  }
  for (let i = 0; i < 50; i++) {
    pois.push({
      id: `food-verified-${i}`,
      name: `Verified ${i}`,
      category: "food",
      lat: 38 + i * 0.01,
      lon: -96.4,
      routeMile: i * 4 + 0.5,
      hours: "Mo-Su 06:00-22:00",
      hoursVerifiedAt: "2026-05-01",
    });
  }

  // Default cap = 180
  const def = selectWaypoints(pois);
  assert.equal(def.length, 180);
  // All 50 verified food + 50 known-hours food + 60 water = 160 food/water, plus 20 bike, 0 lodging
  assert.equal(def.filter((p) => p.id?.startsWith("food-verified-")).length, 50);
  assert.equal(def.filter((p) => p.id?.startsWith("food-hrs-")).length, 50);
  assert.equal(def.filter((p) => p.id?.startsWith("water-nohrs-")).length, 60);
  assert.equal(def.filter((p) => p.category === "bike").length, 20);
  assert.equal(def.filter((p) => p.category === "lodging").length, 0);

  // Final output strictly preserves ascending routeMile order
  for (let i = 1; i < def.length; i++) {
    assert.ok((def[i].routeMile ?? 0) >= (def[i - 1].routeMile ?? 0));
  }

  // Clamping: max=500 -> 200 (COROS DURA limit), max=0 -> 1
  assert.equal(selectWaypoints(pois, 500).length, 200);
  assert.equal(selectWaypoints(pois, 0).length, 1);
  assert.equal(parseGpxQuery(new URLSearchParams("max=999")).maxWaypoints, 200);
  assert.equal(parseGpxQuery(new URLSearchParams("max=-5")).maxWaypoints, 1);
  assert.equal(parseGpxQuery(new URLSearchParams("")).maxWaypoints, 180);
});

// --- buildRouteGpx ---------------------------------------------------------------------

test("buildRouteGpx generates valid GPX 1.1 with <wpt> details, XML escaping, and optional <trk>", () => {
  const pois: GpxPoi[] = [
    {
      id: "osm:node/10",
      name: "Bob & Sue's <Cafe>",
      category: "food",
      lat: 38.404123,
      lon: -96.181701,
      routeMile: 42.5,
      detourM: 120,
      hours: "Mo-Su 06:00-20:00",
      hoursVerifiedAt: "2026-05-15",
      notes: `Cash only & "fresh pie"`,
    },
    {
      id: "osm:node/11",
      name: "City Park",
      category: "water",
      lat: 38.51,
      lon: -96.22,
      routeMile: 65,
      detourM: 0,
    },
  ];

  // With track
  const withTrack = buildRouteGpx({
    name: "Unbound & Friends <2026>",
    routeId: "unbound-xl-2026",
    track: [
      [38.4, -96.18],
      [38.51, -96.22],
    ],
    pois,
  });

  assert.ok(withTrack.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(withTrack.includes('<gpx version="1.1"'));
  assert.ok(withTrack.includes("<name>Unbound &amp; Friends &lt;2026&gt;</name>"));
  assert.ok(withTrack.includes('<wpt lat="38.404123" lon="-96.181701">'));
  assert.ok(withTrack.includes("<name>Bob &amp; Sue&apos;s &lt;Cafe&gt; (6a-8p)</name>"));
  assert.ok(withTrack.includes("mi 42.5"));
  assert.ok(withTrack.includes("120m detour"));
  assert.ok(withTrack.includes("Hours: Mo-Su 06:00-20:00 (verified 2026-05-15)"));
  assert.ok(withTrack.includes("Cash only &amp; &quot;fresh pie&quot;"));
  assert.ok(withTrack.includes("<sym>Food</sym>"));
  assert.ok(withTrack.includes("<type>food</type>"));
  assert.ok(withTrack.includes("<name>City Park (W)</name>"));
  assert.ok(withTrack.includes("<sym>Water Source</sym>"));
  assert.ok(withTrack.includes("<trk>"));
  assert.ok(withTrack.includes('<trkpt lat="38.40000" lon="-96.18000"/>'));
  assert.ok(withTrack.includes('<trkpt lat="38.51000" lon="-96.22000"/>'));

  // Without track (null) -> waypoints-only GPX
  const noTrack = buildRouteGpx({
    name: "Waypoints Only",
    routeId: "wpt-only",
    track: null,
    pois,
  });
  assert.ok(noTrack.includes("<wpt "));
  assert.ok(!noTrack.includes("<trk>"));
  assert.ok(!noTrack.includes("<trkpt"));
});

// --- injectWaypointsIntoGpx ------------------------------------------------------------

test("injectWaypointsIntoGpx inserts <wpt> before <trk> without altering original full-res track", () => {
  const originalTrk = `  <trk>
    <name>My Full-Res Ride</name>
    <trkseg>
      <trkpt lat="38.4041234" lon="-96.1817012"><ele>345.6</ele><time>2026-05-29T10:00:00Z</time></trkpt>
      <trkpt lat="38.4059876" lon="-96.1823456"><ele>347.2</ele><time>2026-05-29T10:01:00Z</time></trkpt>
    </trkseg>
  </trk>`;

  const originalGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="RideWithGPS" xmlns="http://www.topografix.com/GPX/1/1">
  <!-- comment mentioning <trk> should be ignored -->
  <metadata><name>My Full-Res Ride</name></metadata>
  <wpt lat="38.400000" lon="-96.180000"><name>Start</name></wpt>
${originalTrk}
</gpx>`;

  const pois: GpxPoi[] = [
    {
      id: "osm:node/1",
      name: "Casey's",
      category: "food",
      lat: 38.405,
      lon: -96.182,
      routeMile: 1.5,
      detourM: 35,
      hours: "Mo-Su 05:00-23:00",
      hoursVerifiedAt: "2026-05-20",
      notes: "Hot pizza",
    },
  ];

  const enriched = injectWaypointsIntoGpx(originalGpx, pois);

  // Original <trk> block must survive byte-for-byte
  assert.ok(enriched.includes(originalTrk));
  // Existing user <wpt> must survive
  assert.ok(enriched.includes("<name>Start</name>"));
  // Injected <wpt> must come AFTER existing <wpt> and BEFORE <trk> (not inside the comment!)
  const startWptIdx = enriched.indexOf("<name>Start</name>");
  const injectedIdx = enriched.indexOf("<name>Casey&apos;s (5a-11p)</name>");
  const trkIdx = enriched.indexOf(originalTrk);
  assert.ok(startWptIdx > 0 && injectedIdx > startWptIdx && injectedIdx < trkIdx);

  // Works for GPX with only </gpx> (no <trk> or <rte>)
  const bare = `<gpx version="1.1"><metadata><name>Bare</name></metadata></gpx>`;
  const bareEnriched = injectWaypointsIntoGpx(bare, pois);
  assert.ok(bareEnriched.indexOf("<wpt ") < bareEnriched.indexOf("</gpx>"));

  // Returns original unchanged when no eligible POIs
  assert.equal(injectWaypointsIntoGpx(originalGpx, []), originalGpx);
});

// --- HTTP handler GET /gpx/<routeId>[.gpx] ---------------------------------------------

async function callHandler(d1: D1Database, routeId: string, query = "") {
  const url = `https://pietown.bike/gpx/${encodeURIComponent(routeId)}${query}`;
  return (await onRequestGet({
    env: { DB: d1 },
    params: { routeId },
    request: new Request(url),
  } as any)) as Response;
}

test("GET /gpx/<routeId> and /gpx/<routeId>.gpx serve latest GPX with headers, track, and query filters", async () => {
  const { db, d1 } = testDb();
  const trackJson = JSON.stringify([
    [38.4041, -96.1817],
    [38.52, -96.25],
  ]);
  db.prepare(
    `INSERT INTO routes (id, name, race_start, race_days, current_version, changed_since, track)
     VALUES (?, ?, '2026-05-29', 3, 2, 0, ?)`,
  ).run("unbound-xl-2026", "Unbound XL 2026", trackJson);

  const v1 = JSON.stringify({
    routeId: "unbound-xl-2026",
    version: 1,
    pois: [{ id: "old", name: "Old Stop", category: "food", lat: 38.1, lon: -96.1, routeMile: 5 }],
  });
  const v2 = JSON.stringify({
    routeId: "unbound-xl-2026",
    version: 2,
    pois: [
      {
        id: "osm:node/1",
        name: "Casey's",
        category: "food",
        lat: 38.4041,
        lon: -96.1817,
        routeMile: 12.3,
        detourM: 45,
        hours: "Mo-Su 05:00-23:00",
        hoursVerifiedAt: "2026-05-01",
        phone: "+1 620-555-0199",
        notes: "24h pumps",
      },
      {
        id: "osm:node/2",
        name: "Prairie Inn",
        category: "lodging",
        lat: 38.52,
        lon: -96.25,
        routeMile: 55.0,
        detourM: 200,
      },
    ],
  });

  const insertVer = db.prepare(
    `INSERT INTO route_versions (route_id, version, generated_at, body, bytes, sha256, published_by, stops, last_mile)
     VALUES (?, ?, '2026-05-01T00:00:00Z', ?, ?, 'deadbeef', 'test', ?, ?)`,
  );
  insertVer.run("unbound-xl-2026", 1, v1, v1.length, 1, 5);
  insertVer.run("unbound-xl-2026", 2, v2, v2.length, 2, 55);

  // With .gpx suffix
  const resWithExt = await callHandler(d1, "unbound-xl-2026.gpx");
  assert.equal(resWithExt.status, 200);
  assert.equal(resWithExt.headers.get("content-type"), "application/gpx+xml; charset=utf-8");
  assert.equal(
    resWithExt.headers.get("content-disposition"),
    'attachment; filename="unbound-xl-2026-pietown.gpx"',
  );
  assert.equal(resWithExt.headers.get("cache-control"), "public, max-age=300");
  assert.equal(resWithExt.headers.get("access-control-allow-origin"), "*");

  const bodyWithExt = await resWithExt.text();
  assert.ok(bodyWithExt.includes("<name>Unbound XL 2026</name>"));
  assert.ok(bodyWithExt.includes("<name>Casey&apos;s (5a-11p)</name>"));
  assert.ok(bodyWithExt.includes("Tel: +1 620-555-0199"));
  assert.ok(bodyWithExt.includes("<name>Prairie Inn</name>"));
  assert.ok(!bodyWithExt.includes("Old Stop"));
  assert.ok(bodyWithExt.includes("<trk>"));
  assert.ok(bodyWithExt.includes('<trkpt lat="38.40410" lon="-96.18170"/>'));

  // Without .gpx suffix + category filter
  const resNoExt = await callHandler(d1, "unbound-xl-2026", "?cat=F&max=10");
  assert.equal(resNoExt.status, 200);
  assert.equal(
    resNoExt.headers.get("content-disposition"),
    'attachment; filename="unbound-xl-2026-pietown.gpx"',
  );
  const bodyNoExt = await resNoExt.text();
  assert.ok(bodyNoExt.includes("<name>Casey&apos;s (5a-11p)</name>"));
  assert.ok(!bodyNoExt.includes("Prairie Inn"));
});

test("GET /gpx/<routeId> gracefully emits waypoints-only GPX when routes.track is NULL", async () => {
  const { db, d1 } = testDb();
  db.exec(`INSERT INTO routes (id, name, race_days, current_version, changed_since, track)
           VALUES ('tour-divide', 'Tour Divide', 30, 1, 0, NULL)`);
  const body = JSON.stringify({
    routeId: "tour-divide",
    version: 1,
    pois: [{ id: "osm:node/9", name: "Pie Town Cafe", category: "food", lat: 34.298, lon: -108.134, routeMile: 2100 }],
  });
  db.prepare(
    `INSERT INTO route_versions (route_id, version, generated_at, body, bytes, sha256, published_by, stops, last_mile)
     VALUES ('tour-divide', 1, '2026-05-01T00:00:00Z', ?, ?, 'abc', 'test', 1, 2100)`,
  ).run(body, body.length);

  const res = await callHandler(d1, "tour-divide.gpx");
  assert.equal(res.status, 200);
  const xml = await res.text();
  assert.ok(xml.includes("<name>Pie Town Cafe</name>"));
  assert.ok(!xml.includes("<trk>"));
});

test("GET /gpx/<routeId> returns 404 plain text for invalid or unpublished routeId", async () => {
  const { d1 } = testDb();

  for (const badId of ["", ".gpx", "BadUpper", "BadUpper.gpx", "bad_under.gpx", "../etc.gpx", "-dash"]) {
    const res = await callHandler(d1, badId);
    assert.equal(res.status, 404, `expected 404 for ${badId}`);
    assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await res.text(), "Not found");
  }

  const missing = await callHandler(d1, "does-not-exist.gpx");
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await missing.text(), "Not found");
});
