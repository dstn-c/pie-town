import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  abbreviateRegion,
  applyPlaceLookup,
  clusterUnresolvedPois,
  formatGeocodePlace,
  formatNominatimAddress,
  placeGridKey,
  propagateNearbyTowns,
} from "../src/core/places.ts";
import { toRoutePoi, type RoutePoi } from "../src/core/types.ts";

function makePoi(id: string, name: string, lat: number, lon: number, routeMile: number, town?: string | null): RoutePoi {
  return toRoutePoi(
    {
      id,
      name,
      category: "food",
      lat,
      lon,
      routeMile,
      detourM: 50,
      tz: "America/Chicago",
      hours: null,
      hoursSource: null,
      hoursVerifiedAt: null,
      notes: null,
      lastStatus: null,
    },
    { town: town ?? null },
  );
}

describe("places formatting & clustering", () => {
  it("abbreviates US states and Canadian provinces cleanly", () => {
    assert.equal(abbreviateRegion("Kansas"), "KS");
    assert.equal(abbreviateRegion("New Mexico"), "NM");
    assert.equal(abbreviateRegion("British Columbia"), "BC");
    assert.equal(abbreviateRegion("Alberta"), "AB");
    assert.equal(abbreviateRegion("CO"), "CO");
  });

  it("formats native reverse-geocode addresses including backcountry county fallback", () => {
    assert.equal(
      formatGeocodePlace({ city: "Council Grove", region: "Kansas", subregion: "Morris County" }),
      "Council Grove, KS",
    );
    assert.equal(
      formatGeocodePlace({ city: null, district: null, subregion: "Chase County", region: "Kansas" }),
      "Chase County, KS",
    );
    assert.equal(
      formatGeocodePlace({ city: "Banff", region: "Alberta" }),
      "Banff, AB",
    );
  });

  it("formats OSM Nominatim reverse-geocode payloads", () => {
    assert.equal(
      formatNominatimAddress({ town: "Eureka", county: "Greenwood County", "ISO3166-2-lvl4": "US-KS", state: "Kansas" }),
      "Eureka, KS",
    );
    assert.equal(
      formatNominatimAddress({ hamlet: "Pie Town", county: "Catron County", state: "New Mexico" }),
      "Pie Town, NM",
    );
    assert.equal(
      formatNominatimAddress({ county: "Gunnison County", state: "Colorado" }),
      "Gunnison County, CO",
    );
  });

  it("propagates known town tags only to nearby stops within the same town", () => {
    const pois = [
      makePoi("osm:way/254576768", "Pizza Hut", 38.6625, -96.4879, 274.9, "Council Grove"),
      makePoi("osm:way/115686686", "Short Stop", 38.6613, -96.4874, 274.92, null),
      makePoi("osm:node/14079234998", "Casey's", 37.8261, -96.2937, 111.75, null),
    ];

    const res = propagateNearbyTowns(pois);
    assert.equal(res.changed, true);
    assert.equal(res.pois[0].town, "Council Grove");
    assert.equal(res.pois[1].town, "Council Grove");
    assert.equal(res.pois[2].town, null);
  });

  it("clusters stops in the same town into one lookup and upgrades bare towns from cache", () => {
    const pois = [
      makePoi("osm:node/1", "Pizza Hut", 38.6625, -96.4879, 274.9, "Council Grove"),
      makePoi("osm:node/2", "Short Stop", 38.6613, -96.4874, 274.92, null),
      makePoi("osm:node/3", "Casey's", 37.8261, -96.2937, 111.75, null),
      makePoi("osm:node/4", "Pete's", 37.8176, -96.296, 111.7, null),
      makePoi("osm:node/5", "Already Done", 38.4072, -96.1799, 0, "Emporia, KS"),
    ];

    const clusters = clusterUnresolvedPois(pois, {});
    assert.equal(clusters.length, 2);
    assert.deepEqual(clusters[0].indices, [0, 1]);
    assert.deepEqual(clusters[1].indices, [2, 3]);

    const cache: Record<string, string> = {
      [placeGridKey(38.6625, -96.4879)]: "Council Grove, KS",
      [placeGridKey(38.6613, -96.4874)]: "Council Grove, KS",
      [placeGridKey(37.8261, -96.2937)]: "Eureka, KS",
      [placeGridKey(37.8176, -96.296)]: "Eureka, KS",
    };
    const applied = applyPlaceLookup(pois, cache);
    assert.equal(applied.changed, true);
    assert.equal(applied.pois[0].town, "Council Grove, KS");
    assert.equal(applied.pois[1].town, "Council Grove, KS");
    assert.equal(applied.pois[2].town, "Eureka, KS");
    assert.equal(applied.pois[3].town, "Eureka, KS");
    assert.equal(applied.pois[4].town, "Emporia, KS");
    assert.equal(clusterUnresolvedPois(applied.pois, cache).length, 0);
  });
});
