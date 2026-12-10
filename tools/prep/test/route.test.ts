import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { haversineM, simplifyIndices } from "../src/geo.ts";
import { parseGpx } from "../src/gpx.ts";
import { buildRoute, overpassChunks, SegmentIndex } from "../src/route.ts";

const gpxText = readFileSync(new URL("./fixtures/mini.gpx", import.meta.url), "utf8");

test("parseGpx joins segments, reads elevation, waypoints and name", () => {
  const gpx = parseGpx(gpxText);
  assert.equal(gpx.points.length, 53);
  assert.equal(gpx.name, "Mini Divide");
  assert.deepEqual(gpx.points[0], { lat: 45, lon: -110, ele: 1800 });
  assert.equal(gpx.waypoints.length, 1);
  assert.equal(gpx.waypoints[0].name, "Mid & north");
  assert.equal(gpx.waypoints[0].type, "Water");
});

test("parseGpx falls back to route points, handles self-closing tags and drops duplicates", () => {
  const gpx = parseGpx(`<gpx><rte><name>R</name>
    <rtept lon='-110' lat='45'/><rtept lat="45" lon="-110"/><rtept lat="45.01" lon="-110"/>
    <!-- <rtept lat="0" lon="0"/> --></rte></gpx>`);
  assert.equal(gpx.points.length, 2);
  assert.equal(gpx.points[1].ele, null);
  assert.equal(gpx.name, "R");
});

test("parseGpx rejects non-GPX and empty tracks", () => {
  assert.throws(() => parseGpx("<kml/>"), /Not a GPX/);
  assert.throws(() => parseGpx("<gpx><trk></trk></gpx>"), /fewer than 2/);
});

test("haversine: 0.1° of latitude ≈ 11.12 km", () => {
  const d = haversineM({ lat: 45, lon: -110 }, { lat: 45.1, lon: -110 });
  assert.ok(Math.abs(d - 11_119.5) < 5, String(d));
});

test("buildRoute computes cumulative distance and climbing", () => {
  const route = buildRoute(parseGpx(gpxText).points);
  // 11.12 km north + 7.86 km east + 4.72 km back west
  assert.ok(Math.abs(route.lengthM - 23_690) < 30, String(route.lengthM));
  assert.ok(route.gainM > 0);
  for (let i = 1; i < route.cumDistM.length; i++) assert.ok(route.cumDistM[i] > route.cumDistM[i - 1]);
});

test("simplify keeps only corners of straight legs", () => {
  const pts = parseGpx(gpxText).points;
  const kept = simplifyIndices(pts, 10).map((i) => [pts[i].lat, pts[i].lon]);
  assert.deepEqual(kept, [
    [45, -110],
    [45.1, -110],
    [45.1, -109.9],
    [45.1, -109.96],
  ]);
});

test("overpassChunks respects the length limit and covers the route", () => {
  const route = buildRoute(parseGpx(gpxText).points);
  const chunks = overpassChunks(route, 10, 9_000);
  assert.equal(chunks[0].startM, 0);
  assert.equal(chunks.at(-1)!.endM, route.lengthM);
  for (let i = 1; i < chunks.length; i++) assert.equal(chunks[i].startM, chunks[i - 1].endM);
  // Each chunk is within the limit unless it is a single (long) segment.
  for (const c of chunks) assert.ok(c.endM - c.startM <= 9_000 || c.points.length === 2);
  assert.equal(overpassChunks(route, 10, 50_000).length, 1);
});

test("SegmentIndex.snap finds each pass of an out-and-back", () => {
  const route = buildRoute(parseGpx(gpxText).points);
  const index = new SegmentIndex(route);
  const passes = index.snap({ lat: 45.1005, lon: -109.96 }, 1000, 8047);
  assert.equal(passes.length, 2);
  assert.ok(Math.abs(passes[0].alongM - 14_260) < 50, String(passes[0].alongM));
  assert.ok(Math.abs(passes[1].alongM - route.lengthM) < 50, String(passes[1].alongM));
  assert.ok(passes[0].distM > 50 && passes[0].distM < 60);
  // Close passes merge into one.
  assert.equal(index.snap({ lat: 45.1009, lon: -109.92 }, 1000, 8047).length, 1);
  // Nothing outside the corridor.
  assert.equal(index.snap({ lat: 45.05, lon: -109.95 }, 1000, 8047).length, 0);
});
