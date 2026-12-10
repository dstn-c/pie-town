import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseGpx } from "../src/gpx.ts";
import { centerOf, loadOsmFiles, parseLine } from "../src/osm-file.ts";
import { buildRoute, SegmentIndex } from "../src/route.ts";
import { osmiumFilters, overpassFilters } from "../src/tags.ts";

// osm-mini.geojsonseq is real `osmium export -f geojsonseq -a type,id` output
// for osm-mini.osm (regenerate: npm run extract -- --pbf <sorted pbf of it>).
const FIXTURE = new URL("./fixtures/osm-mini.geojsonseq", import.meta.url).pathname;
const route = buildRoute(parseGpx(readFileSync(new URL("./fixtures/mini.gpx", import.meta.url), "utf8")).points);
const index = new SegmentIndex(route);

test("tag filters for both sources come from one list", () => {
  assert.deepEqual(osmiumFilters(), [
    "nwr/amenity=restaurant,cafe,fast_food,fuel,drinking_water,water_point",
    "nwr/shop=convenience,supermarket,general,bicycle",
    "nwr/natural=spring",
    "nwr/tourism=hotel,motel,guest_house,hostel,camp_site",
  ]);
  assert.equal(overpassFilters()[2], "[natural=spring]");
  assert.match(overpassFilters()[0], /^\[amenity~"\^\(restaurant\|cafe\|/);
});

test("parseLine maps nodes, ways and relations to Overpass-shaped elements", () => {
  const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
  const els = lines.map(parseLine);
  assert.deepEqual(els[0], {
    type: "node", id: 1, lat: 45.05, lon: -110.003,
    tags: { shop: "convenience", name: "Mercantile", opening_hours: "Mo-Su 08:00-20:00" },
  });
  const camp = els.find((e) => e?.type === "way")!;
  assert.equal(camp.id, 20);
  assert.ok(Math.abs(camp.center!.lat - 45.091) < 1e-9 && Math.abs(camp.center!.lon + 110.001) < 1e-9);
  const motel = els.find((e) => e?.type === "relation")!;
  assert.equal(motel.id, 50);
  assert.equal(motel.tags!.name, "Divide Motel");
});

test("parseLine skips blank lines and features without a POI tag", () => {
  assert.equal(parseLine(""), null);
  assert.equal(parseLine("\x1e"), null);
  const untagged = { type: "Feature", geometry: { type: "Point", coordinates: [-110, 45] }, properties: { "@type": "node", "@id": 9, highway: "stop" } };
  assert.equal(parseLine(JSON.stringify(untagged)), null);
  assert.throws(() => parseLine("{not json"));
});

test("centerOf uses the bounding-box centre", () => {
  assert.deepEqual(centerOf({ type: "LineString", coordinates: [[0, 0], [2, 4]] }), { lat: 2, lon: 1 });
});

test("loadOsmFiles keeps POIs near the route and merges duplicates across files", async () => {
  const { elements, reports } = await loadOsmFiles([FIXTURE, FIXTURE], index, 1000);
  // 6 features (the campground appears as a line and an area); the cafe is ~47 km off route.
  assert.deepEqual(reports.map((r) => [r.features, r.kept]), [[6, 5], [6, 5]]);
  assert.deepEqual(elements.map((e) => `${e.type}/${e.id}`).sort(), ["node/1", "node/2", "relation/50", "way/20"]);
});

test("loadOsmFiles rejects other file types and reports the bad line", async () => {
  await assert.rejects(loadOsmFiles(["x.osm.pbf"], index, 1000), /expected a \.geojsonseq/);
  const dir = mkdtempSync(join(tmpdir(), "osm-"));
  const bad = join(dir, "bad.geojsonseq");
  writeFileSync(bad, readFileSync(FIXTURE, "utf8") + "\x1e{oops\n");
  await assert.rejects(loadOsmFiles([bad], index, 1000), /bad\.geojsonseq:7:/);
});
