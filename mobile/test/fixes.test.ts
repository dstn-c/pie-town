import test from "node:test";
import assert from "node:assert/strict";
import { buildRoute } from "../src/prep/index.ts";
import { applyFixes, parseFixesPayload } from "../src/core/fixes.ts";
import { RoutePositionTracker } from "../src/core/position.ts";
import { toRoutePoi } from "../src/core/types.ts";

const sampleRoute = buildRoute([
  { lat: 42.0, lon: -108.0, ele: 2000 },
  { lat: 42.05, lon: -108.0, ele: 2050 },
  { lat: 42.1, lon: -108.0, ele: 2100 },
]);

test("applyFixes replaces OSM stops, drops closed stops, and snaps website-only stops", () => {
  const initial = [
    toRoutePoi({
      id: "osm:node/1",
      name: "Old Store",
      category: "food",
      lat: 42.05,
      lon: -108.0,
      routeMile: 3.45,
      detourM: 0,
      tz: "America/Denver",
      hours: null,
      hoursSource: null,
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    }),
    toRoutePoi({
      id: "osm:node/2",
      name: "Shuttered Cafe",
      category: "food",
      lat: 42.08,
      lon: -108.0,
      routeMile: 5.5,
      detourM: 0,
      tz: "America/Denver",
      hours: "24/7",
      hoursSource: "osm",
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    }),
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

  const merged = applyFixes(sampleRoute, initial, fixes);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, "gpx:spring-1");
  assert.equal(merged[1].id, "osm:node/1");
  assert.equal(merged[1].name, "Updated Store");
  assert.equal(merged[1].hours, "Mo-Su 07:00-20:00");
});

test("toRoutePoi and applyFixes propagate stored phone numbers", () => {
  const fromCatalog = toRoutePoi({
    id: "osm:node/9",
    name: "Pie-O-Neer",
    category: "food",
    lat: 42.05,
    lon: -108.0,
    routeMile: 3.45,
    detourM: 0,
    tz: "America/Denver",
    hours: null,
    hoursSource: null,
    hoursVerifiedAt: null,
    notes: null,
    phone: "+1 575-772-2700",
    lastStatus: null,
  });
  assert.equal(fromCatalog.phone, "+1 575-772-2700");

  const fixes = parseFixesPayload({
    stops: [
      {
        id: "osm:node/9",
        name: "Pie-O-Neer",
        category: "food",
        lat: 42.05,
        lon: -108.0,
        tz: "America/Denver",
        hours: null,
        hoursSource: null,
        hoursVerifiedAt: null,
        notes: null,
        phone: "+1 575-772-9999",
        closed: false,
      },
    ],
  });
  const merged = applyFixes(sampleRoute, [fromCatalog], fixes);
  assert.equal(merged[0].phone, "+1 575-772-9999");
});

test("RoutePositionTracker tracks along route and holds when off-route", () => {
  const tracker = new RoutePositionTracker(sampleRoute, 150, 1000);
  const on = tracker.update({ lat: 42.05, lon: -108.0 });
  assert.ok(on && on.onRoute);
  assert.ok(on.alongM > 5000 && on.alongM < 6000);

  // Far off route -> holds last alongM
  const off = tracker.update({ lat: 42.05, lon: -107.8 });
  assert.ok(off);
  assert.equal(off.onRoute, false);
  assert.equal(off.alongM, on.alongM);
});
