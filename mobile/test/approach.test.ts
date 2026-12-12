import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROACH_DISTANCE_OPTIONS,
  formatApproachAlert,
  getApproachDistanceOptions,
  selectApproachAlerts,
} from "../src/core/approach.ts";
import {
  METERS_PER_MILE,
  toRoutePoi,
  type AheadLine,
  type Category,
  type OpenState,
} from "../src/core/types.ts";

function makeAheadLine(overrides: {
  poiId?: string;
  fullName?: string;
  town?: string | null;
  distance?: string;
  eta?: string;
  state?: OpenState;
  detail?: string;
  routeM?: number;
  detourM?: number;
  category?: Category;
  kinds?: string;
}): AheadLine {
  const category = overrides.category ?? "food";
  const fullName = overrides.fullName ?? "Casey's";
  const routeM = overrides.routeM ?? 10 * METERS_PER_MILE;
  const state = overrides.state ?? "OPEN";
  const poi = toRoutePoi(
    {
      id: overrides.poiId ?? "osm:node/1",
      name: fullName,
      category,
      lat: 37.82,
      lon: -96.29,
      routeMile: routeM / METERS_PER_MILE,
      detourM: overrides.detourM ?? 0,
      tz: "America/Chicago",
      hours: state === "UNKNOWN" ? null : "Mo-Su 06:00-23:00",
      hoursSource: "osm",
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    },
    { town: overrides.town ?? null },
  );

  return {
    kinds: overrides.kinds ?? category.toUpperCase(),
    name: fullName,
    town: overrides.town ?? null,
    distance: overrides.distance ?? "4.8 mi",
    inTime: "30m",
    eta: overrides.eta ?? "18:45",
    state,
    stateLabel: state === "UNKNOWN" ? "?" : state,
    detail: overrides.detail ?? "till 23:00",
    poiId: poi.id,
    lat: poi.lat,
    lon: poi.lon,
    routeM,
    detourM: poi.detourM,
    category,
    fullName,
    status: {
      poi,
      etaMs: Date.parse("2027-06-14T23:45:00Z"),
      state,
      closesAtMs: null,
      opensAtMs: null,
      confidence: { score: 0.9, level: "HIGH" },
      comment: null,
    },
  };
}

test("APPROACH_DISTANCE_OPTIONS exposes imperial and metric labels with stable meter values", () => {
  assert.equal(APPROACH_DISTANCE_OPTIONS[0].valueM, 0);
  assert.deepEqual(
    getApproachDistanceOptions(true),
    [
      { label: "Off", value: 0 },
      { label: "3 mi", value: 4828 },
      { label: "5 mi", value: 8047 },
      { label: "10 mi", value: 16093 },
    ],
  );
  assert.deepEqual(
    getApproachDistanceOptions(false),
    [
      { label: "Off", value: 0 },
      { label: "5 km", value: 4828 },
      { label: "8 km", value: 8047 },
      { label: "15 km", value: 16093 },
    ],
  );
});

test("formatApproachAlert formats OPEN, TIGHT, CLOSED, and UNKNOWN stops for head-unit banners", () => {
  const open = formatApproachAlert(
    makeAheadLine({
      poiId: "osm:node/1",
      fullName: "Casey's",
      town: "Eureka, KS",
      distance: "4.8 mi",
      state: "OPEN",
      detail: "till 23:00",
      eta: "18:45",
    }),
    true,
  );
  assert.deepEqual(open, {
    poiId: "osm:node/1",
    title: "Casey's (Eureka, KS)",
    body: "4.8 mi · OPEN till 23:00 (ETA 18:45)",
    status: "OPEN",
  });

  const tight = formatApproachAlert(
    makeAheadLine({
      poiId: "osm:node/2",
      fullName: "Pie-O-Neer",
      town: "Pie Town, NM",
      distance: "4.9 mi",
      state: "TIGHT",
      detail: "till 16:00",
      eta: "15:40",
    }),
    true,
  );
  assert.deepEqual(tight, {
    poiId: "osm:node/2",
    title: "Pie-O-Neer (Pie Town, NM)",
    body: "4.9 mi · TIGHT closes 16:00 (ETA 15:40)",
    status: "TIGHT",
  });

  const closed = formatApproachAlert(
    makeAheadLine({
      poiId: "osm:node/3",
      fullName: "General Store",
      town: null,
      distance: "4.7 mi",
      state: "CLOSED",
      detail: "opens 07:00",
      eta: "21:10",
    }),
    true,
  );
  assert.deepEqual(closed, {
    poiId: "osm:node/3",
    title: "General Store",
    body: "4.7 mi · CLOSED (opens 07:00)",
    status: "CLOSED",
  });

  const unknown = formatApproachAlert(
    makeAheadLine({
      poiId: "osm:node/4",
      fullName: "Trailhead Pump",
      town: null,
      category: "water",
      distance: "4.5 mi",
      state: "UNKNOWN",
      detail: "no hours",
      eta: "18:20",
    }),
    true,
  );
  assert.deepEqual(unknown, {
    poiId: "osm:node/4",
    title: "Trailhead Pump",
    body: "4.5 mi · ? no hours (ETA 18:20)",
    status: "UNKNOWN",
  });
});

test("formatApproachAlert enforces 42-char title cap and handles missing or redundant towns", () => {
  const withLongTown = formatApproachAlert(
    makeAheadLine({
      fullName: "Mountain Crossroads Grocery & Grill",
      town: "Silverthorne, Colorado",
      distance: "7.7 km",
    }),
    false,
  );
  assert.equal(withLongTown.title, "Mountain Crossroads Grocery & Grill");
  assert.ok(withLongTown.title.length <= 42);
  assert.ok(withLongTown.body.startsWith("7.7 km · "));

  const veryLongName = formatApproachAlert(
    makeAheadLine({
      fullName: "Super Long Historic Continental Divide General Mercantile & Bakery",
      town: "Helena, MT",
    }),
    true,
  );
  assert.ok(veryLongName.title.length <= 42);
  assert.ok(veryLongName.title.endsWith("…"));

  const redundantTown = formatApproachAlert(
    makeAheadLine({
      fullName: "Pie Town Cafe",
      town: "Pie Town",
    }),
    true,
  );
  assert.equal(redundantTown.title, "Pie Town Cafe");
});

test("selectApproachAlerts returns empty when Off (thresholdM <= 0)", () => {
  const notified = new Set<string>();
  const lines = [makeAheadLine({ poiId: "a", routeM: 5000 })];
  assert.deepEqual(selectApproachAlerts(lines, 1000, 0, notified, true), []);
  assert.deepEqual(selectApproachAlerts(lines, 1000, -100, notified, true), []);
  assert.equal(notified.size, 0);
});

test("selectApproachAlerts fires once per stop within threshold and ignores behind/far stops", () => {
  const notified = new Set<string>();
  const lines = [
    makeAheadLine({ poiId: "behind", fullName: "Behind Stop", routeM: 10_000 }),
    makeAheadLine({ poiId: "at-pos", fullName: "Right Here", routeM: 12_000 }),
    makeAheadLine({ poiId: "near", fullName: "Near Cafe", routeM: 18_000 }),
    makeAheadLine({ poiId: "far", fullName: "Far Cafe", routeM: 25_000 }),
  ];

  // currentRouteM = 12_000, threshold = 8_047 -> only "near" (6_000 m ahead) qualifies
  const first = selectApproachAlerts(lines, 12_000, 8047, notified, true);
  assert.equal(first.length, 1);
  assert.equal(first[0].poiId, "near");
  assert.ok(notified.has("near"));

  // Next tick slightly further along: "near" is already notified, "far" is still out of range
  const second = selectApproachAlerts(lines, 12_500, 8047, notified, true);
  assert.deepEqual(second, []);
});

test("selectApproachAlerts caps town spam at 2 per tick and prioritizes food & water first", () => {
  const notified = new Set<string>();
  const lines = [
    makeAheadLine({ poiId: "lodge-1", fullName: "Town Motel", category: "lodging", routeM: 10_500 }),
    makeAheadLine({ poiId: "bike-1", fullName: "Trail Bike Shop", category: "bike", routeM: 11_000 }),
    makeAheadLine({ poiId: "water-1", fullName: "Park Spigot", category: "water", routeM: 12_000 }),
    makeAheadLine({ poiId: "food-1", fullName: "Casey's", category: "food", routeM: 12_500 }),
    makeAheadLine({ poiId: "food-2", fullName: "Corner Diner", category: "food", routeM: 13_000 }),
    makeAheadLine({ poiId: "lodge-2", fullName: "Inn", category: "lodging", routeM: 13_200 }),
  ];

  const alerts = selectApproachAlerts(lines, 10_000, 8047, notified, true);
  assert.equal(alerts.length, 2);
  assert.deepEqual(
    alerts.map((a) => a.poiId),
    ["water-1", "food-1"],
  );
  assert.equal(notified.size, 2);
  assert.ok(notified.has("water-1"));
  assert.ok(notified.has("food-1"));
});

test("selectApproachAlerts resets notified stop after rider rewinds > thresholdM + 3000 m behind", () => {
  const notified = new Set<string>();
  const stopRouteM = 20_000;
  const thresholdM = 8047;
  const lines = [makeAheadLine({ poiId: "stop-1", fullName: "Oasis Market", routeM: stopRouteM })];

  // Approach stop at 15_000 (5 km ahead <= 8047 m) -> fires
  const first = selectApproachAlerts(lines, 15_000, thresholdM, notified, true);
  assert.equal(first.length, 1);
  assert.ok(notified.has("stop-1"));

  // Slight backward jitter to 10_000 (10 km ahead <= 8047 + 3000 = 11_047 m) -> stays notified
  assert.deepEqual(selectApproachAlerts(lines, 10_000, thresholdM, notified, true), []);
  assert.ok(notified.has("stop-1"));

  // Rewind far behind to 8_000 (12 km ahead > 11_047 m) -> pruned from notifiedIds
  assert.deepEqual(selectApproachAlerts(lines, 8_000, thresholdM, notified, true), []);
  assert.equal(notified.has("stop-1"), false);

  // Re-approach at 15_000 -> fires again cleanly
  const again = selectApproachAlerts(lines, 15_000, thresholdM, notified, true);
  assert.equal(again.length, 1);
  assert.equal(again[0].poiId, "stop-1");
});
