// The race page's pure helpers (public/race/race-core.js).
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-ignore: plain JS module served to browsers
import { ahead, gaps, sections, statusAt } from "../public/race/race-core.js";

const file = {
  hoursWindow: [1000, 10_000],
  pois: [
    { id: "a", name: "Store", category: "food", routeMile: 10, open: [[1100, 1600], [2500, 3000]], openUnknown: [] },
    { id: "b", name: "Spring", category: "water", routeMile: 30, open: null, openUnknown: null },
    { id: "c", name: "Diner", category: "food", routeMile: 50, open: [[1000, 9000]], openUnknown: [[4000, 4100]] },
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
