import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildRouteData, normalizeName } from "../src/build.ts";
import { classify } from "../src/classify.ts";
import { parseGpx } from "../src/gpx.ts";
import { buildRoute } from "../src/route.ts";

const route = buildRoute(parseGpx(readFileSync(new URL("./fixtures/mini.gpx", import.meta.url), "utf8")).points);
const elements = JSON.parse(readFileSync(new URL("./fixtures/overpass-mini.json", import.meta.url), "utf8")).elements;

function run() {
  return buildRouteData({
    route,
    elements,
    routeId: "mini",
    version: 2,
    generatedAt: "2026-12-08T00:00:00Z",
    corridorM: 1000,
    tzLookup: () => "America/Denver",
    checkHours: (h) => (h === "sometimes maybe" ? "unexpected token" : null),
  });
}

test("classify maps tags to categories", () => {
  const cats = (tags: Record<string, string>) => classify(tags).map((c) => c.category);
  assert.deepEqual(cats({ shop: "supermarket" }), ["food"]);
  assert.deepEqual(cats({ amenity: "fuel" }), []);
  assert.deepEqual(cats({ amenity: "fuel", shop: "convenience" }), ["food"]);
  assert.deepEqual(cats({ amenity: "fuel", "fuel:shop": "yes" }), ["food"]);
  assert.deepEqual(cats({ natural: "spring" }), ["water"]);
  assert.deepEqual(cats({ natural: "spring", drinking_water: "no" }), []);
  assert.deepEqual(cats({ tourism: "camp_site", name: "Kelly Flats" }), ["lodging"]);
  assert.deepEqual(cats({ tourism: "camp_site", drinking_water: "yes" }), ["water", "lodging"]);
  assert.deepEqual(cats({ shop: "bicycle" }), ["bike"]);
  assert.deepEqual(cats({ amenity: "bench" }), []);
});

test("normalizeName ignores case, accents and punctuation", () => {
  assert.equal(normalizeName("Trail Café"), normalizeName("trail cafe"));
  assert.equal(normalizeName("A&B Store"), "a and b store");
});

test("output matches the §6 schema keys and order", () => {
  const { data } = run();
  assert.deepEqual(Object.keys(data), ["routeId", "version", "generatedAt", "timezoneStrategy", "pois"]);
  assert.deepEqual(Object.keys(data.pois[0]), [
    "id", "name", "category", "lat", "lon", "routeMile", "detourM", "tz",
    "hours", "hoursSource", "hoursVerifiedAt", "notes", "lastStatus",
  ]);
  assert.equal(data.version, 2);
  assert.equal(data.timezoneStrategy, "per-poi");
});

test("pipeline: dedupe, corridor, out-and-back passes, multi-category, sorting", () => {
  const { data, report } = run();
  const ids = data.pois.map((p) => p.id);
  assert.deepEqual(ids, [
    "osm:node/5",         // spring, mi ~1.4
    "osm:node/1",         // Mercantile (node wins over the hours-less building way)
    "osm:node/8",         // Spoke Shop
    "osm:node/9",         // Trail Café
    "osm:node/10",        // Diner
    "osm:node/3",         // water, first pass
    "osm:way/7#lodging",  // Pine Camp
    "osm:way/7#water",
    "osm:node/3#p2",      // water, second pass (end of the out-and-back)
  ]);
  for (let i = 1; i < data.pois.length; i++) assert.ok(data.pois[i].routeMile >= data.pois[i - 1].routeMile);

  assert.equal(report.merged, 1);
  assert.equal(report.outsideCorridor, 1); // Too Far Grill
  assert.deepEqual(report.byCategory, { food: 3, water: 4, lodging: 1, bike: 1 });

  const merc = data.pois.find((p) => p.id === "osm:node/1")!;
  assert.equal(merc.hours, "Mo-Su 08:00-20:00");
  assert.equal(merc.hoursSource, "osm");
  assert.ok(Math.abs(merc.routeMile - 3.45) < 0.02, String(merc.routeMile));
  assert.ok(Math.abs(merc.detourM - 236) <= 2, String(merc.detourM));
  assert.equal(merc.tz, "America/Denver");
  assert.equal(merc.lastStatus, null);

  const spring = data.pois.find((p) => p.id === "osm:node/5")!;
  assert.equal(spring.name, "Spring");
  assert.equal(spring.notes, "Spring: treat before drinking");
  assert.equal(spring.hours, null);
  assert.equal(spring.hoursSource, null);

  assert.equal(data.pois.find((p) => p.id === "osm:node/9")!.hoursVerifiedAt, "2026-06-01");
  assert.equal(data.pois.find((p) => p.id === "osm:way/7#water")!.notes, "Campground water");
});

test("report lists missing and unparseable hours", () => {
  const { report } = run();
  // Water never counts as missing hours; the campground (lodging) and Diner do.
  assert.deepEqual(report.missingHours.map((m) => m.id), ["osm:node/10", "osm:way/7#lodging"]);
  assert.deepEqual(report.invalidHours, [
    { id: "osm:node/8", name: "Spoke Shop", hours: "sometimes maybe", error: "unexpected token" },
  ]);
});

test("classify: bare unnamed campsites are dispersed (skipped); established ones are lodging", async () => {
  const { classify } = await import("../src/classify.ts");
  assert.deepEqual(classify({ tourism: "camp_site" }), []);
  assert.deepEqual(classify({ tourism: "camp_site", toilets: "no" }), []);
  assert.deepEqual(classify({ tourism: "camp_site", name: "Kelly Flats" }).map((c) => c.category), ["lodging"]);
  assert.deepEqual(classify({ tourism: "camp_site", operator: "USFS" }).map((c) => c.category), ["lodging"]);
  assert.deepEqual(classify({ tourism: "camp_site", drinking_water: "yes" }).map((c) => c.category).sort(), ["lodging", "water"]);
  assert.deepEqual(classify({ tourism: "motel" }).map((c) => c.category), ["lodging"]);
});
