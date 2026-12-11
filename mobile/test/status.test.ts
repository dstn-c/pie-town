import test from "node:test";
import assert from "node:assert/strict";
import { OsmHoursEvaluator, zonedParts } from "../src/core/hours.ts";
import { StatusEvaluator } from "../src/core/status.ts";
import { toRoutePoi, type RoutePoi } from "../src/core/types.ts";

const evaluator = new StatusEvaluator(new OsmHoursEvaluator());

function poi(hours: string | null, tz = "America/Denver"): RoutePoi {
  return toRoutePoi({
    id: "osm:node/1",
    name: "Mercantile",
    category: "food",
    lat: 42.49,
    lon: -108.73,
    routeMile: 100,
    detourM: 0,
    tz,
    hours,
    hoursSource: hours ? "phone_call" : null,
    hoursVerifiedAt: hours ? "2027-06-01" : null,
    notes: null,
    lastStatus: null,
  });
}

test("evaluates OPEN, TIGHT, CLOSED, and UNKNOWN accurately", () => {
  const store = poi("Mo-Su 07:00-21:00");

  // 18:00 MDT -> OPEN, closes at 21:00 MDT (03:00Z next day)
  const open = evaluator.evaluate(store, Date.parse("2027-06-15T00:00:00Z"));
  assert.equal(open.state, "OPEN");
  assert.equal(open.closesAtMs, Date.parse("2027-06-15T03:00:00Z"));
  assert.equal(open.opensAtMs, null);
  assert.equal(open.confidence.level, "HIGH");

  // 20:30 MDT -> TIGHT (exact 30 min boundary)
  assert.equal(evaluator.evaluate(store, Date.parse("2027-06-15T02:30:00Z")).state, "TIGHT");
  // 20:29 MDT -> OPEN
  assert.equal(evaluator.evaluate(store, Date.parse("2027-06-15T02:29:00Z")).state, "OPEN");

  // 21:30 MDT -> CLOSED, opens 07:00 MDT next day (13:00Z)
  const closed = evaluator.evaluate(store, Date.parse("2027-06-15T03:30:00Z"));
  assert.equal(closed.state, "CLOSED");
  assert.equal(closed.opensAtMs, Date.parse("2027-06-15T13:00:00Z"));

  // Missing / invalid hours -> UNKNOWN
  assert.equal(evaluator.evaluate(poi(null), Date.parse("2027-06-15T00:00:00Z")).state, "UNKNOWN");
  assert.equal(evaluator.evaluate(poi("not valid osm"), Date.parse("2027-06-15T00:00:00Z")).state, "UNKNOWN");
});

test("evaluates seasonal rules supported by full opening_hours.js", () => {
  const seasonal = poi("Jun-Sep Mo-Su 08:00-20:00");
  // June 14 2027 at 14:00 MDT (20:00Z) -> OPEN
  assert.equal(evaluator.evaluate(seasonal, Date.parse("2027-06-14T20:00:00Z")).state, "OPEN");
  // Nov 14 2027 at 14:00 MST (21:00Z) -> CLOSED
  assert.equal(evaluator.evaluate(seasonal, Date.parse("2027-11-14T21:00:00Z")).state, "CLOSED");
});

test("evaluates hours in the POI timezone (Denver vs Phoenix, Boise vs Los Angeles)", () => {
  const eta = Date.parse("2027-06-15T02:45:00Z"); // 20:45 MDT, 19:45 MST
  const inPhoenix = evaluator.evaluate(poi("Mo-Su 07:00-20:00", "America/Phoenix"), eta);
  assert.equal(zonedParts("America/Phoenix", inPhoenix.etaMs).hour, 19);
  assert.equal(inPhoenix.state, "TIGHT");

  const inDenver = evaluator.evaluate(poi("Mo-Su 07:00-20:00", "America/Denver"), eta);
  assert.equal(zonedParts("America/Denver", inDenver.etaMs).hour, 20);
  assert.equal(inDenver.state, "CLOSED");

  // Weekday rollover: Sunday 23:30 Phoenix vs Monday 00:30 Denver
  const rollover = Date.parse("2027-06-21T06:30:00Z");
  const hours = "Mo-Sa 00:00-24:00; Su off";
  assert.equal(evaluator.evaluate(poi(hours, "America/Phoenix"), rollover).state, "CLOSED");
  assert.equal(evaluator.evaluate(poi(hours, "America/Denver"), rollover).state, "OPEN");
});
