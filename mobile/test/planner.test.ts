import test from "node:test";
import assert from "node:assert/strict";
import { EtaEngine } from "../src/core/eta.ts";
import { OsmHoursEvaluator } from "../src/core/hours.ts";
import { ResupplyPlanner, ResupplySummary } from "../src/core/planner.ts";
import { StatusEvaluator } from "../src/core/status.ts";
import { toRoutePoi, type PaceEstimate } from "../src/core/types.ts";

const planner = new ResupplyPlanner(new EtaEngine(), new StatusEvaluator(new OsmHoursEvaluator()));
const pace: PaceEstimate = { flatSpeedMps: 4.0, source: "rolling", movingTimeMs: 45 * 60_000, observedSpeedMps: 4.0 };
const nowMs = Date.parse("2027-06-14T18:00:00Z"); // 12:00 MDT

test("outlook finds nearest, nextOpen, and distinct ifClosed fallback", () => {
  const pois = [
    toRoutePoi({
      id: "osm:node/1",
      name: "Closed Diner",
      category: "food",
      lat: 42.0,
      lon: -108.0,
      routeMile: 10,
      detourM: 0,
      tz: "America/Denver",
      hours: "Mo off; Tu-Su 08:00-20:00",
      hoursSource: "osm",
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    }),
    toRoutePoi({
      id: "osm:node/2",
      name: "Open Store",
      category: "food",
      lat: 42.1,
      lon: -108.0,
      routeMile: 15,
      detourM: 0,
      tz: "America/Denver",
      hours: "Mo-Su 07:00-21:00",
      hoursSource: "phone_call",
      hoursVerifiedAt: "2027-06-01",
      notes: null,
      lastStatus: null,
    }),
    toRoutePoi({
      id: "osm:node/3",
      name: "Fallback Cafe",
      category: "food",
      lat: 42.2,
      lon: -108.0,
      routeMile: 30,
      detourM: 0,
      tz: "America/Denver",
      hours: "24/7",
      hoursSource: "osm",
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    }),
  ];

  const statuses = planner.upcoming(pois, nowMs, 0, pace);
  const outlook = planner.outlook(statuses, "food");
  assert.equal(outlook.nearest?.poi.id, "osm:node/1");
  assert.equal(outlook.nearest?.state, "CLOSED");
  assert.equal(outlook.nextOpen?.poi.id, "osm:node/2");
  assert.equal(outlook.ifClosed?.poi.id, "osm:node/3");
});

test("ahead merges multi-category stops at the same pass", () => {
  const pois = [
    toRoutePoi({
      id: "osm:node/10#food",
      name: "Campground Store",
      category: "food",
      lat: 42.0,
      lon: -108.0,
      routeMile: 12,
      detourM: 50,
      tz: "America/Denver",
      hours: "Mo-Su 08:00-20:00",
      hoursSource: "osm",
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    }),
    toRoutePoi({
      id: "osm:node/10#water",
      name: "Campground Store",
      category: "water",
      lat: 42.0,
      lon: -108.0,
      routeMile: 12,
      detourM: 50,
      tz: "America/Denver",
      hours: null,
      hoursSource: null,
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    }),
  ];

  const statuses = planner.upcoming(pois, nowMs, 0, pace);
  const ahead = ResupplySummary.ahead(statuses, 0, nowMs, true, 10);
  assert.equal(ahead.length, 1);
  assert.equal(ahead[0].kinds, "FOOD WATER");
  assert.equal(ahead[0].state, "OPEN");
});
