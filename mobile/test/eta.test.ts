import test from "node:test";
import assert from "node:assert/strict";
import { ElevationProfile, EtaEngine } from "../src/core/eta.ts";
import type { PaceEstimate, PositionSample } from "../src/core/types.ts";

const engine = new EtaEngine();
const t0 = Date.parse("2027-06-14T14:00:00Z");

function segment(opts: {
  startSec: number;
  durationSec: number;
  speedMps: number;
  moving?: boolean;
  startM?: number;
  startElevationM?: number;
  climbPerSec?: number;
  stepSec?: number;
}): PositionSample[] {
  const moving = opts.moving ?? true;
  const startM = opts.startM ?? 0;
  const startEle = opts.startElevationM ?? 1000;
  const climbPerSec = opts.climbPerSec ?? 0;
  const stepSec = opts.stepSec ?? 10;
  const out: PositionSample[] = [];
  for (let s = 0; s <= opts.durationSec; s += stepSec) {
    out.push({
      timestampMs: t0 + (opts.startSec + s) * 1000,
      distanceAlongRouteM: startM + opts.speedMps * s,
      elevationM: startEle + climbPerSec * s,
      isMoving: moving,
    });
  }
  return out;
}

const flatPace = (speedMps: number): PaceEstimate => ({
  flatSpeedMps: speedMps,
  source: "rolling",
  movingTimeMs: 45 * 60_000,
  observedSpeedMps: speedMps,
});

test("steady riding gives rolling pace capped at 45 min", () => {
  const pace = engine.estimatePace(segment({ startSec: 0, durationSec: 3600, speedMps: 5.0 }));
  assert.equal(pace.source, "rolling");
  assert.ok(Math.abs(pace.flatSpeedMps - 5.0) < 1e-9);
  assert.ok(Math.abs((pace.observedSpeedMps ?? 0) - 5.0) < 1e-9);
  assert.equal(pace.movingTimeMs, 45 * 60_000);
});

test("stopped time does not count towards pace", () => {
  const samples = [
    ...segment({ startSec: 0, durationSec: 1200, speedMps: 5.0 }),
    ...segment({ startSec: 1210, durationSec: 1790, speedMps: 0.0, moving: false, startM: 6000 }),
    ...segment({ startSec: 3010, durationSec: 1200, speedMps: 5.0, startM: 6000 }),
  ].reverse(); // out of order
  const pace = engine.estimatePace(samples);
  assert.equal(pace.source, "rolling");
  assert.ok(Math.abs(pace.flatSpeedMps - 5.0) < 1e-9);
  assert.equal(pace.movingTimeMs, 40 * 60_000);
});

test("falls back to default pace when moving time is insufficient", () => {
  const empty = engine.estimatePace([]);
  assert.equal(empty.source, "default");
  assert.equal(empty.flatSpeedMps, engine.config.defaultFlatSpeedMps);
  assert.equal(empty.observedSpeedMps, null);

  assert.equal(engine.estimatePace(segment({ startSec: 0, durationSec: 300, speedMps: 7.0 })).source, "default");
  assert.equal(engine.estimatePace(segment({ startSec: 0, durationSec: 7200, speedMps: 5.0, stepSec: 600 })).source, "default");

  const eta = engine.eta(t0, 0, 40_000, empty);
  assert.equal(eta, t0 + 10_000 * 1000);
});

test("climbing time is removed from observed pace", () => {
  const samples = segment({
    startSec: 0,
    durationSec: 2700,
    speedMps: 4500 / 2700,
    climbPerSec: 300 / 2700,
  });
  const pace = engine.estimatePace(samples);
  assert.equal(pace.source, "rolling");
  assert.ok(Math.abs(pace.flatSpeedMps - 5.0) < 0.05);
});

test("remaining climb and planned stops add time to ETA", () => {
  const profile = new ElevationProfile([
    { distanceM: 0, elevationM: 1000 },
    { distanceM: 5000, elevationM: 1600 },
    { distanceM: 10_000, elevationM: 1600 },
  ]);
  // 10 km at 5 m/s = 2000 s + 600 m climb at 600 m/h = 3600 s + 1800 s planned stop = 7400 s
  const eta = engine.eta(t0, 0, 10_000, flatPace(5.0), profile, [{ routeM: 4000, durationMs: 1800 * 1000 }]);
  assert.equal(eta, t0 + 7400 * 1000);
});
