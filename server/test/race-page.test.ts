// The race page's pure helpers (public/race/race-core.js).
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-ignore: plain JS module served to browsers
import { ahead, boundsAroundRider, buildCourseLine, createProjection, gaps, geoBounds, nearestMileOnCourse, positionAtMile, ribbonBins, sections, splitCourseAtMile, statusAt } from "../public/race/race-core.js";

const file = {
  hoursWindow: [1000, 10_000],
  pois: [
    { id: "a", name: "Store", category: "food", lat: 40.0, lon: -105.0, routeMile: 10, open: [[1100, 1600], [2500, 3000]], openUnknown: [] },
    { id: "b", name: "Spring", category: "water", lat: 40.25, lon: -105.0, routeMile: 30, open: null, openUnknown: null },
    { id: "c", name: "Diner", category: "food", lat: 40.5, lon: -105.2, routeMile: 50, open: [[1000, 9000]], openUnknown: [[4000, 4100]] },
  ],
};

test("statusAt: open, closed with next opening, unknown spans and outside the window", () => {
  assert.deepEqual(statusAt(file.pois[0], file.hoursWindow, 1200), { state: "open", next: 1600 });
  assert.deepEqual(statusAt(file.pois[0], file.hoursWindow, 2000), { state: "closed", next: 2500 });
  assert.deepEqual(statusAt(file.pois[0], file.hoursWindow, 5000), { state: "closed", next: null });
  assert.equal(statusAt(file.pois[1], file.hoursWindow, 1200).state, "unknown");
  assert.equal(statusAt(file.pois[2], file.hoursWindow, 4050).state, "unknown");
  assert.equal(statusAt(file.pois[0], file.hoursWindow, 500).state, "unknown");
});

test("ahead: arrival times from mile and pace, filtered by kind", () => {
  const rows = ahead(file, 0, 1000, 10);
  assert.deepEqual(rows.map((r: any) => [r.poi.id, r.eta, r.state]), [["a", 1060, "closed"], ["b", 1180, "unknown"], ["c", 1300, "open"]]);
  assert.deepEqual(ahead(file, 20, 1000, 10, 12, new Set(["food"])).map((r: any) => r.poi.id), ["c"]);
});

test("gaps and sections", () => {
  assert.deepEqual(gaps(file, "food", 1)[0], { from: 10, to: 50, miles: 40 });
  assert.deepEqual(sections(file, 25).map((s: any) => [s.from, s.pois.length]), [[0, 1], [25, 1], [50, 1]]);
});

test("buildCourseLine uses raw track when available and falls back to ordered POIs", () => {
  const fromPois = buildCourseLine(file.pois, null);
  assert.equal(fromPois.length, 3);
  assert.deepEqual(fromPois.map((p: any) => p.mile), [10, 30, 50]);

  const fromTrack = buildCourseLine(file.pois, [[40.0, -105.0], [40.25, -105.0], [40.5, -105.0]]);
  assert.equal(fromTrack.length, 3);
  assert.equal(fromTrack[0].mile, 0);
  assert.ok(Math.abs(fromTrack[2].mile - 50) < 1e-6);
  assert.ok(Math.abs(fromTrack[1].mile - 25) < 0.2);
});

test("positionAtMile and splitCourseAtMile interpolate smoothly along the course", () => {
  const line = buildCourseLine(file.pois, null);
  const mid = positionAtMile(line, 20);
  assert.ok(Math.abs(mid.lat - 40.125) < 1e-6);
  assert.ok(Math.abs(mid.lon - -105.0) < 1e-6);

  const split = splitCourseAtMile(line, 20);
  assert.equal(split.ridden.length, 2);
  assert.equal(split.ridden[1].mile, 20);
  assert.equal(split.remaining.length, 3);
  assert.equal(split.remaining[0].mile, 20);
});

test("createProjection, nearestMileOnCourse, and boundsAroundRider support dragging and zoom", () => {
  const line = buildCourseLine(file.pois, null);
  const bounds = geoBounds(line);
  const proj = createProjection(bounds, 720, 340, 28);
  assert.ok(proj && proj.milesPerPx > 0);

  const projected = line.map((p: any) => ({ ...proj.toXY(p.lat, p.lon), mile: p.mile }));
  // Point halfway between mile 10 and mile 30 should map cleanly to mile 20.
  const midX = (projected[0].x + projected[1].x) / 2;
  const midY = (projected[0].y + projected[1].y) / 2;
  const draggedMile = nearestMileOnCourse(projected, midX + 5, midY);
  assert.ok(Math.abs(draggedMile - 20) < 0.25, `expected ~20, got ${draggedMile}`);

  const rows = ahead(file, 15, 1000, 10, 5);
  const zoomed = boundsAroundRider(line, 15, rows);
  assert.ok(zoomed && zoomed.minLat < 40.0 && zoomed.maxLat > 40.5);
});

test("ribbonBins buckets stops left-to-right with open/closed/unknown status and passed flag", () => {
  const bins = ribbonBins(file, 20, 1000, 10, 50, new Set(["food", "water"]), 10);
  assert.equal(bins.length, 10);
  // Mile 10 is bin 2 (behind rider at mile 20 -> passed=true, state at now=1000 is closed)
  assert.equal(bins[2].total, 1);
  assert.equal(bins[2].passed, true);
  assert.equal(bins[2].state, "closed");
  // Mile 30 is bin 6 (ahead -> passed=false, spring has unknown hours)
  assert.equal(bins[6].total, 1);
  assert.equal(bins[6].passed, false);
  assert.equal(bins[6].state, "unknown");
  // Mile 50 is clamped into last bin 9 (ahead -> open)
  assert.equal(bins[9].total, 1);
  assert.equal(bins[9].passed, false);
  assert.equal(bins[9].state, "open");
});
