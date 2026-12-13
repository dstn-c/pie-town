import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  auditHoursBatch,
  detectHoursAnomalies,
  parseGpxDescHours,
} from "../src/audit.ts";
import { discoverHoursSubpages, fetchAndExtractHours } from "../src/extract-hours.ts";
import { stageHoursBatch } from "../src/sampler.ts";

describe("detectHoursAnomalies", () => {
  it("flags single-day JSON-LD, happy-hour short windows, AM/PM flips, and lodging dining hours", () => {
    const oneDay = detectHoursAnomalies({
      stopId: "osm:node/1",
      hours: "Mo 17:00-21:00",
      category: "food",
    });
    assert.ok(oneDay.some((a) => a.code === "single_day_schedule"));

    const happyHour = detectHoursAnomalies({
      stopId: "osm:node/2",
      hours: "Mo-Su 16:00-18:00",
      category: "food",
    });
    assert.ok(happyHour.some((a) => a.code === "short_window_happy_hour"));

    const flipped = detectHoursAnomalies({
      stopId: "osm:way/3",
      hours: "Mo-Th,Su 08:00-23:00; Fr,Sa 20:00-24:00",
      category: "food",
    });
    assert.ok(flipped.some((a) => a.code === "evening_only_inversion"));

    const lodgingDining = detectHoursAnomalies({
      stopId: "osm:way/4#lodging",
      hours: "Mo-Fr 16:00-21:00; Sa,Su 10:00-21:00",
      category: "lodging",
    });
    assert.ok(lodgingDining.some((a) => a.code === "lodging_dining_hours"));

    const clean = detectHoursAnomalies({
      stopId: "osm:way/5",
      hours: "Mo-Su 06:00-22:00",
      category: "food",
    });
    assert.equal(clean.length, 0);
  });
});

describe("parseGpxDescHours", () => {
  it("parses RideWithGPS community waypoint descriptions into strict OSM opening_hours", () => {
    assert.equal(parseGpxDescHours("Open daily: 7am-7pm\nph: 970-641-0674"), "Mo-Su 07:00-19:00");
    assert.equal(parseGpxDescHours("Open Wed-Mon 9am-5pm"), "Mo,We-Su 09:00-17:00");
    assert.equal(parseGpxDescHours("Open 24hrs\nph: 575-388-5007"), "24/7");
    assert.equal(
      parseGpxDescHours("Sunday & Monday: 7-2\nTuesday - Saturday: 5:30 - 7"),
      "Mo,Su 07:00-14:00; Tu-Sa 05:30-19:00",
    );
    assert.equal(
      parseGpxDescHours("M-F 9 AM - 6:30 PM\nSAT 9 AM - 6 PM\nSUN Closed\n406-297-3504"),
      "Mo-Fr 09:00-18:30; Sa 09:00-18:00",
    );
  });

  it("flags quoted customer reviews / comment-only hours with no_concrete_hours", () => {
    const a = detectHoursAnomalies({
      stopId: "osm:node/999",
      category: "food",
      hours: '"Easily the best dining experience in eureka springs!"',
    });
    assert.ok(a.some((x) => x.code === "no_concrete_hours"));
  });
});

describe("auditHoursBatch with GPX cross-check", () => {
  it("separates verified vs needsReview and detects GPX agreement and conflicts", () => {
    const dir = mkdtempSync(join(tmpdir(), "hours-mcp-audit-"));
    try {
      const gpxPath = join(dir, "td.gpx");
      writeFileSync(
        gpxPath,
        `<?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1">
          <wpt lat="38.5361" lon="-105.9943">
            <name>Safeway</name>
            <cmt>food</cmt>
            <desc>Open daily: 6am-10pm</desc>
            <type>food</type>
          </wpt>
          <wpt lat="38.4063" lon="-106.4166">
            <name>Tomichi Creek Trading Post</name>
            <cmt>food</cmt>
            <desc>Open daily: 7am-7pm</desc>
            <type>food</type>
          </wpt>
        </gpx>`,
        "utf8",
      );

      const staged = stageHoursBatch(
        [
          {
            stopId: "osm:way/125489007",
            name: "Safeway",
            category: "food",
            lat: 38.53614,
            lon: -105.99438,
            tz: "America/Denver",
            proposedHours: "Mo-Su 06:00-22:00",
            confidence: "high",
            sourceType: "json-ld",
            website: "https://local.safeway.com/co/salida",
          },
          {
            stopId: "osm:way/202754929",
            name: "Tomichi Creek Trading Post",
            category: "food",
            lat: 38.40628,
            lon: -106.41659,
            tz: "America/Denver",
            proposedHours: "Mo-Su 08:00-17:00",
            confidence: "medium",
            sourceType: "text",
            website: "https://tomichicreek.example",
          },
          {
            stopId: "osm:node/999",
            name: "Happy Hour Spot",
            category: "food",
            lat: 39.5,
            lon: -106.0,
            tz: "America/Denver",
            proposedHours: "Mo-Fr 14:00-17:00",
            confidence: "medium",
            sourceType: "text",
            website: "https://happy.example",
          },
        ],
        { sampleEvery: 100, userId: 4, pendingOnly: true, now: "2026-12-11T00:00:00Z" },
      );

      const report = auditHoursBatch(staged.jsonPayload, { gpxPath });
      assert.equal(report.summary.total, 3);
      assert.equal(report.summary.gpxAgreedCount, 1);
      assert.equal(report.summary.gpxConflictCount, 1);
      assert.equal(report.summary.anomalyCount, 1);
      assert.equal(report.summary.verifiedCount, 1);
      assert.equal(report.summary.needsReviewCount, 2);
      assert.doesNotMatch(report.cleanSql, /osm:node\/999/);
      assert.match(report.cleanSql, /osm:way\/125489007/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("same-origin subpage discovery and fallback", () => {
  it("discovers /hours and /contact links and skips external/non-http links", () => {
    const html = `
      <nav>
        <a href="https://otherdomain.com/hours">External</a>
        <a href="tel:+15551234567">Call</a>
        <a href="/contact-us">Contact</a>
        <a href="/hours-and-location">Hours &amp; Location</a>
      </nav>
    `;
    const urls = discoverHoursSubpages(html, "https://trailcafe.example/");
    assert.deepEqual(urls, [
      "https://trailcafe.example/hours-and-location",
      "https://trailcafe.example/contact-us",
    ]);
  });

  it("fetches same-origin /hours subpage when landing page has no hours", async () => {
    const visited: string[] = [];
    const res = await fetchAndExtractHours(
      "https://trailcafe.example/",
      { lat: 38.53, lon: -105.99, tz: "America/Denver" },
      {
        followSubpages: true,
        fetcher: async (input) => {
          const url = String(input);
          visited.push(url);
          if (url === "https://trailcafe.example/") {
            return new Response(
              `<html><body><h1>Welcome</h1><a href="/hours">Hours</a></body></html>`,
              { status: 200, headers: { "content-type": "text/html" } },
            );
          }
          if (url === "https://trailcafe.example/hours") {
            return new Response(
              `<html><body><p>Monday - Sunday: 7:00 AM - 8:00 PM</p></body></html>`,
              { status: 200, headers: { "content-type": "text/html" } },
            );
          }
          return new Response("Not Found", { status: 404 });
        },
      },
    );

    assert.deepEqual(visited, [
      "https://trailcafe.example/",
      "https://trailcafe.example/hours",
    ]);
    assert.ok(res.best);
    assert.equal(res.best.hours, "Mo-Su 07:00-20:00");
    assert.equal(res.finalUrl, "https://trailcafe.example/hours");
  });
});
