import test from "node:test";
import assert from "node:assert/strict";
import { EtaEngine } from "../src/core/eta.ts";
import { diffAheadStopUpdates, formatAlertNotification } from "../src/core/fixDiff.ts";
import { applyFixes, parseFixesPayload } from "../src/core/fixes.ts";
import { OsmHoursEvaluator } from "../src/core/hours.ts";
import { StatusEvaluator } from "../src/core/status.ts";
import { METERS_PER_MILE, toRoutePoi, type PaceEstimate, type RoutePoi } from "../src/core/types.ts";
import { buildRoute } from "../src/prep/index.ts";

const etaEngine = new EtaEngine();
const statusEvaluator = new StatusEvaluator(new OsmHoursEvaluator());
const pace: PaceEstimate = {
  flatSpeedMps: 4.0,
  source: "rolling",
  movingTimeMs: 45 * 60_000,
  observedSpeedMps: 4.0,
};

// 2027-06-14T18:00:00Z = 12:00 MDT (America/Denver is UTC-6 in June)
const nowMs = Date.parse("2027-06-14T18:00:00Z");

function makePoi(overrides: Partial<Parameters<typeof toRoutePoi>[0]> & { id: string; name: string }): RoutePoi {
  return toRoutePoi({
    category: "food",
    lat: 42.0,
    lon: -108.0,
    routeMile: 10,
    detourM: 0,
    tz: "America/Denver",
    hours: "Mo-Su 08:00-20:00",
    hoursSource: "osm",
    hoursVerifiedAt: null,
    notes: null,
    lastStatus: null,
    ...overrides,
  });
}

test("detects closed/removed stop ahead and ignores removed stop behind currentRouteM", () => {
  const behind = makePoi({ id: "osm:node/1", name: "Behind Store", routeMile: 5 });
  const ahead = makePoi({ id: "osm:node/2", name: "Ahead Diner", routeMile: 12 });

  const currentRouteM = 8 * METERS_PER_MILE;
  const alerts = diffAheadStopUpdates({
    before: [behind, ahead],
    after: [],
    currentRouteM,
    nowMs,
    pace,
    etaEngine,
    statusEvaluator,
    imperial: true,
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].poiId, "osm:node/2");
  assert.equal(alerts[0].name, "Ahead Diner");
  assert.equal(alerts[0].kind, "closed");
  assert.equal(alerts[0].oldState, "OPEN");
  assert.equal(alerts[0].newState, "CLOSED");
  assert.equal(alerts[0].summary, "Marked closed by riders");
  assert.match(alerts[0].etaText, /^\d{2}:\d{2}$/);
});

test("detects updated hours changing OPEN -> CLOSED and CLOSED -> OPEN", () => {
  // 4 miles ahead at 4 m/s (~1609.344 * 4 / 4 = 1609.344s = ~27 min) -> ETA ~12:27 MDT
  const before = [
    makePoi({
      id: "osm:node/10",
      name: "Pie Town Cafe",
      routeMile: 14,
      hours: "Mo-Su 07:00-20:00",
    }),
    makePoi({
      id: "osm:node/11",
      name: "Trail Bakery",
      routeMile: 18,
      hours: "Mo off; Tu-Su 07:00-20:00",
    }),
  ];
  const after = [
    makePoi({
      id: "osm:node/10",
      name: "Pie Town Cafe",
      routeMile: 14,
      hours: "Mo off; Tu-Su 07:00-20:00",
    }),
    makePoi({
      id: "osm:node/11",
      name: "Trail Bakery",
      routeMile: 18,
      hours: "Mo-Su 07:00-20:00",
    }),
  ];

  const alerts = diffAheadStopUpdates({
    before,
    after,
    currentRouteM: 10 * METERS_PER_MILE,
    nowMs,
    pace,
    etaEngine,
    statusEvaluator,
    imperial: true,
  });

  assert.equal(alerts.length, 2);

  assert.equal(alerts[0].poiId, "osm:node/10");
  assert.equal(alerts[0].kind, "updated");
  assert.equal(alerts[0].oldState, "OPEN");
  assert.equal(alerts[0].newState, "CLOSED");
  assert.equal(alerts[0].summary, `Now CLOSED at ${alerts[0].etaText} ETA`);

  assert.equal(alerts[1].poiId, "osm:node/11");
  assert.equal(alerts[1].kind, "updated");
  assert.equal(alerts[1].oldState, "CLOSED");
  assert.equal(alerts[1].newState, "OPEN");
  assert.equal(alerts[1].summary, "Hours updated: OPEN till 20:00");
});

test("detects newly added stop ahead and ignores updates/additions behind currentRouteM", () => {
  const before = [
    makePoi({ id: "osm:node/1", name: "Old Behind", routeMile: 4, hours: "Mo-Su 08:00-20:00" }),
  ];
  const after = [
    makePoi({ id: "osm:node/1", name: "Renamed Behind", routeMile: 4, hours: "Mo off" }),
    makePoi({ id: "gpx:behind-tap", name: "Behind Tap", category: "water", routeMile: 9, hours: null }),
    makePoi({
      id: "gpx:oasis",
      name: "Rider Water Cache",
      category: "water",
      routeMile: 15,
      hours: "Mo-Su 06:00-22:00",
    }),
  ];

  const alerts = diffAheadStopUpdates({
    before,
    after,
    currentRouteM: 10 * METERS_PER_MILE,
    nowMs,
    pace,
    etaEngine,
    statusEvaluator,
    imperial: false,
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].poiId, "gpx:oasis");
  assert.equal(alerts[0].kind, "added");
  assert.equal(alerts[0].oldState, undefined);
  assert.equal(alerts[0].newState, "OPEN");
  assert.equal(alerts[0].summary, "Added stop: OPEN till 22:00");
});

test("dedupes multi-category physical places per pass while preserving separate passes", () => {
  const before = [
    makePoi({ id: "osm:node/50#food", name: "Camp Store", category: "food", routeMile: 12 }),
    makePoi({ id: "osm:node/50#water", name: "Camp Store", category: "water", routeMile: 12, hours: null }),
    makePoi({ id: "osm:node/50#food#p2", name: "Camp Store", category: "food", routeMile: 40 }),
    makePoi({ id: "osm:node/50#water#p2", name: "Camp Store", category: "water", routeMile: 40, hours: null }),
  ];
  const after = [
    makePoi({ id: "osm:node/50#food", name: "Camp Store", category: "food", routeMile: 12, notes: "Closed Mondays" }),
    makePoi({ id: "osm:node/50#water", name: "Camp Store", category: "water", routeMile: 12, hours: null, notes: "Closed Mondays" }),
    makePoi({ id: "osm:node/50#food#p2", name: "Camp Store", category: "food", routeMile: 40, notes: "Closed Mondays" }),
    makePoi({ id: "osm:node/50#water#p2", name: "Camp Store", category: "water", routeMile: 40, hours: null, notes: "Closed Mondays" }),
  ];

  const alerts = diffAheadStopUpdates({
    before,
    after,
    currentRouteM: 0,
    nowMs,
    pace,
    etaEngine,
    statusEvaluator,
    imperial: true,
  });

  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].poiId, "osm:node/50#food");
  assert.equal(alerts[0].routeMile, 12);
  assert.equal(alerts[1].poiId, "osm:node/50#food#p2");
  assert.equal(alerts[1].routeMile, 40);
});

test("formatAlertNotification handles empty, single, and multiple alerts", () => {
  assert.equal(formatAlertNotification([]), null);

  const single = formatAlertNotification([
    {
      poiId: "osm:node/1",
      name: "Pie Town Cafe",
      routeMile: 14,
      kind: "updated",
      summary: "Now CLOSED at 16:30 ETA",
      oldState: "OPEN",
      newState: "CLOSED",
      etaText: "16:30",
    },
  ]);
  assert.deepEqual(single, {
    title: "Pie Town Cafe",
    body: "Now CLOSED at 16:30 ETA",
  });

  const multi = formatAlertNotification([
    {
      poiId: "osm:node/1",
      name: "Pie Town Cafe",
      routeMile: 14,
      kind: "updated",
      summary: "Now CLOSED at 16:30 ETA",
      oldState: "OPEN",
      newState: "CLOSED",
      etaText: "16:30",
    },
    {
      poiId: "osm:node/2",
      name: "General Store",
      routeMile: 20,
      kind: "updated",
      summary: "Hours updated: OPEN till 20:00",
      oldState: "UNKNOWN",
      newState: "OPEN",
      etaText: "17:15",
    },
    {
      poiId: "osm:node/3",
      name: "Old Diner",
      routeMile: 25,
      kind: "closed",
      summary: "Marked closed by riders",
      oldState: "OPEN",
      newState: "CLOSED",
      etaText: "18:00",
    },
    {
      poiId: "gpx:spring",
      name: "New Spring",
      routeMile: 30,
      kind: "added",
      summary: "Added stop at 18:45 ETA",
      newState: "UNKNOWN",
      etaText: "18:45",
    },
  ]);

  assert.ok(multi);
  assert.equal(multi.title, "4 stops ahead updated");
  assert.ok(multi.body.includes("Pie Town Cafe: Now CLOSED at 16:30 ETA"));
  assert.ok(multi.body.includes("General Store: Hours updated: OPEN till 20:00"));
  assert.ok(multi.body.includes("Old Diner: Marked closed by riders"));
  assert.ok(multi.body.includes("+1 more"));
});

test("integrates with applyFixes output", () => {
  const route = buildRoute([
    { lat: 42.0, lon: -108.0, ele: 2000 },
    { lat: 42.05, lon: -108.0, ele: 2050 },
    { lat: 42.1, lon: -108.0, ele: 2100 },
  ]);

  const before = [
    makePoi({ id: "osm:node/1", name: "Old Store", lat: 42.05, lon: -108.0, routeMile: 3.45, hours: null }),
    makePoi({ id: "osm:node/2", name: "Shuttered Cafe", lat: 42.08, lon: -108.0, routeMile: 5.5, hours: "24/7" }),
  ];

  const fixes = parseFixesPayload({
    stops: [
      {
        id: "osm:node/1",
        name: "Updated Store",
        category: "food",
        lat: 42.05,
        lon: -108.0,
        tz: "America/Denver",
        hours: "Mo-Su 07:00-20:00",
        hoursSource: "phone_call",
        hoursVerifiedAt: "2027-06-01",
        notes: "Pie inside",
        closed: false,
      },
      {
        id: "osm:node/2",
        name: "Shuttered Cafe",
        category: "food",
        lat: 42.08,
        lon: -108.0,
        tz: "America/Denver",
        hours: null,
        hoursSource: null,
        hoursVerifiedAt: null,
        notes: null,
        closed: true,
      },
      {
        id: "gpx:spring-1",
        name: "Trail Spring",
        category: "water",
        lat: 42.02,
        lon: -108.0,
        tz: "America/Denver",
        hours: null,
        hoursSource: null,
        hoursVerifiedAt: null,
        notes: "Filter recommended",
        closed: false,
      },
    ],
  });

  const after = applyFixes(route, before, fixes);
  const alerts = diffAheadStopUpdates({
    before,
    after,
    currentRouteM: 0,
    nowMs,
    pace,
    etaEngine,
    statusEvaluator,
    imperial: true,
  });

  assert.equal(alerts.length, 3);
  assert.deepEqual(
    alerts.map((a) => [a.poiId, a.kind]),
    [
      ["gpx:spring-1", "added"],
      ["osm:node/1", "updated"],
      ["osm:node/2", "closed"],
    ],
  );
  const notif = formatAlertNotification(alerts);
  assert.ok(notif);
  assert.equal(notif.title, "3 stops ahead updated");
});
