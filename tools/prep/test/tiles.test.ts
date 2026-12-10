import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRoute } from "../src/route.ts";
import { simplifiedTrack } from "../src/browser.ts";
import { cellOf, cellsInBox, cellsNearRoute, fromRecord, toRecord } from "../src/tiles.ts";

test("cellOf: quarter-degree cells, negative longitudes floor down", () => {
  assert.equal(cellOf(40.58, -105.08), "162_-421");
  assert.equal(cellOf(-0.1, 0.1), "-1_0");
});

const tz = () => "America/Denver";

test("toRecord keeps resupply stops only, trims tags, remembers the tag count", () => {
  assert.equal(toRecord({ type: "node", id: 1, lat: 40, lon: -105, tags: { amenity: "bench" } }, tz), null);
  assert.equal(toRecord({ type: "node", id: 2, lat: 40, lon: -105, tags: { tourism: "camp_site" } }, tz), null, "dispersed campsite");
  const rec = toRecord({ type: "way", id: 3, center: { lat: 40.1234567, lon: -105.7654321 }, tags: { shop: "convenience", name: "Pie Shop", opening_hours: "Mo-Su 08:00-18:00", building: "yes", source: "survey" } }, tz)!;
  assert.deepEqual(rec, ["w", 3, 40.123457, -105.765432, { name: "Pie Shop", shop: "convenience", opening_hours: "Mo-Su 08:00-18:00" }, 5, "America/Denver"]);
  const el = fromRecord(rec);
  assert.equal(el.type, "way");
  assert.deepEqual(el.center, { lat: 40.123457, lon: -105.765432 });
  assert.equal(Object.keys(el.tags!).length, 5, "padded back to the original count");
  assert.equal(el.tags!.name, "Pie Shop");
});

test("cellsNearRoute covers long straight segments and the corridor across a cell edge", () => {
  const route = buildRoute([
    { lat: 40.49, lon: -105.9, ele: null },
    { lat: 40.49, lon: -104.1, ele: null }, // 150 km straight, just below the 40.5 edge
  ]);
  const cells = cellsNearRoute(route, 2000);
  for (const lon of [-105.9, -105.2, -104.6, -104.1]) {
    assert.ok(cells.includes(cellOf(40.49, lon)), `on-route cell at ${lon}`);
    assert.ok(cells.includes(cellOf(40.51, lon)), `corridor reaches the cell above at ${lon}`);
  }
  assert.ok(!cells.includes(cellOf(41.2, -105)));
});

test("cellsInBox", () => {
  assert.deepEqual(cellsInBox(40.1, -105.3, 40.3, -105.1), ["160_-422", "160_-421", "161_-422", "161_-421"]);
});

test("simplifiedTrack keeps the ends and fits the size limit", () => {
  const pts = Array.from({ length: 20000 }, (_, i) => ({ lat: 40 + i * 0.0005 + (i % 2) * 0.0003, lon: -105 + Math.sin(i / 50) * 0.01 }));
  const t = simplifiedTrack(pts);
  assert.ok(JSON.stringify(t).length <= 90_000);
  assert.deepEqual(t[0], [40, -105]);
  assert.equal(t[t.length - 1][0], Math.round(pts[19999].lat * 1e5) / 1e5);
});
