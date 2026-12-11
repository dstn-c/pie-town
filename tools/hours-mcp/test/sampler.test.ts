import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeSuggestionFingerprint,
  sampleSuggestion,
  stageHoursBatch,
  type SampleInput,
} from "../src/sampler.ts";

describe("sampleSuggestion — high-risk routing", () => {
  it("always routes closed === true to pending", () => {
    const res = sampleSuggestion({
      stopId: "osm:node/100",
      proposedHours: null,
      closed: true,
      confidence: "high",
      website: "https://example.com",
    });
    assert.equal(res.decision, "pending");
    assert.equal(res.riskTier, "high");
    assert.equal(res.requiresModeratorReview, true);
    assert.equal(res.fields.closed, 1);
    assert.equal(res.status, "pending");
  });

  it("always routes overwriting existing non-empty hours to pending", () => {
    const res = sampleSuggestion({
      stopId: "osm:node/101",
      proposedHours: "Mo-Su 08:00-20:00",
      existingHours: "Mo-Su 07:00-21:00",
      confidence: "high",
      sourceType: "json-ld",
      website: "https://example.com",
    });
    assert.equal(res.decision, "pending");
    assert.equal(res.riskTier, "high");
    assert.ok(res.reasons.includes("overwrites_existing_hours"));
  });

  it("always routes low confidence or warnings to pending", () => {
    const lowConf = sampleSuggestion({
      stopId: "osm:node/102",
      proposedHours: "Mo-Fr 09:00-17:00",
      confidence: "low",
    });
    assert.equal(lowConf.decision, "pending");
    assert.equal(lowConf.riskTier, "high");

    const warned = sampleSuggestion({
      stopId: "osm:node/103",
      proposedHours: "Mo-Fr 09:00-17:00",
      confidence: "high",
      warnings: ["Seasonal validFrom present"],
    });
    assert.equal(warned.decision, "pending");
    assert.equal(warned.riskTier, "high");
  });
});

describe("sampleSuggestion — deterministic 1-in-N sampling", () => {
  it("is deterministic for identical inputs", () => {
    const input: SampleInput = {
      stopId: "osm:node/42",
      proposedHours: "Mo-Su 07:00-22:00",
      confidence: "high",
      sourceType: "json-ld",
      website: "https://store42.example",
      phone: "+1 555-0142",
    };
    const a = sampleSuggestion(input, { sampleEvery: 5, now: "2026-12-10T00:00:00Z" });
    const b = sampleSuggestion(input, { sampleEvery: 5, now: "2026-12-10T00:00:00Z" });
    assert.deepEqual(a, b);
  });

  it("routes 100% of clean items to pending with needsHumanCallCheck=true when sampleEvery=1", () => {
    const res = sampleSuggestion(
      {
        stopId: "osm:way/999",
        proposedHours: "Mo-Fr 08:00-18:00",
        confidence: "medium",
        sourceType: "text",
        phone: "+1 555-0199",
      },
      { sampleEvery: 1 },
    );
    assert.equal(res.decision, "pending");
    assert.equal(res.riskTier, "spot_check");
    assert.equal(res.needsHumanCallCheck, true);
    assert.equal(res.bucket, 0);
  });

  it("splits clean new hours roughly 1-in-N pending (needsHumanCallCheck) and (N-1)/N auto", () => {
    const inputs: SampleInput[] = Array.from({ length: 100 }, (_, i) => ({
      stopId: `osm:node/${1000 + i}`,
      proposedHours: "Mo-Su 08:00-20:00",
      confidence: "high",
      sourceType: "json-ld",
      website: `https://shop-${i}.example`,
      phone: `+1 555-${String(1000 + i)}`,
    }));

    const batch = stageHoursBatch(inputs, {
      sampleEvery: 5,
      now: "2026-12-10T12:00:00Z",
    });

    assert.equal(batch.summary.total, 100);
    assert.equal(batch.summary.highRiskCount, 0);
    assert.equal(
      batch.summary.pendingCount,
      batch.summary.humanCallCheckCount,
    );
    assert.equal(
      batch.summary.pendingCount + batch.summary.autoCount,
      100,
    );
    // Exact deterministic count for these 100 IDs: roughly 20 pending, 80 auto.
    assert.ok(batch.summary.pendingCount >= 10 && batch.summary.pendingCount <= 35);
    assert.ok(batch.summary.autoCount >= 65 && batch.summary.autoCount <= 90);
    for (const p of batch.jsonPayload.pending) {
      assert.equal(p.needsHumanCallCheck, true);
      assert.equal(p.status, "pending");
    }
    for (const a of batch.jsonPayload.auto) {
      assert.equal(a.needsHumanCallCheck, false);
      assert.equal(a.status, "applied");
    }
  });
});

describe("D1 SQL and fingerprint compatibility", () => {
  it("exports D1-compatible suggestions SQL and matching fingerprint", () => {
    const batch = stageHoursBatch(
      [
        {
          stopId: "osm:node/777",
          proposedHours: "24/7",
          confidence: "high",
          sourceType: "json-ld",
          website: "https://o'reilly.example",
        },
      ],
      { sampleEvery: 1, now: "2026-12-10T12:00:00Z" },
    );

    const item = batch.items[0];
    const expectedFp = computeSuggestionFingerprint("osm:node/777", {
      hours: "24/7",
      hours_source: "community_sheet",
      hours_verified_at: "2026-12-10",
    });
    assert.equal(item.fingerprint, expectedFp);
    assert.match(batch.sql, /INSERT INTO suggestions \(stop_id, user_id, fields, fingerprint, comment, status, created_at, decided_at, decided_by\) VALUES/);
    // Properly escapes single quote in website URL comment
    assert.match(batch.sql, /o''reilly\.example/);
  });

  it("emits baseline stops upsert, userId attribution, and pendingOnly review mode", () => {
    const batch = stageHoursBatch(
      [
        {
          stopId: "osm:node/888",
          name: "Pie-O-Neer Pies",
          category: "food",
          lat: 34.298,
          lon: -108.134,
          tz: "America/Denver",
          proposedHours: "We-Su 11:00-16:00",
          confidence: "high",
          sourceType: "json-ld",
          website: "https://pieoneer.example",
        },
      ],
      { sampleEvery: 5, userId: 2, pendingOnly: true, now: "2026-12-10T12:00:00Z" },
    );

    assert.equal(batch.summary.pendingCount, 1);
    assert.equal(batch.summary.autoCount, 0);
    assert.equal(batch.items[0].status, "pending");
    assert.equal(batch.items[0].userId, 2);
    assert.match(
      batch.sql,
      /INSERT INTO stops \(id, name, category, lat, lon, tz, hours, hours_source, hours_verified_at, notes, closed, updated_at, updated_by\) VALUES \('osm:node\/888', 'Pie-O-Neer Pies', 'food', 34\.298, -108\.134, 'America\/Denver', NULL, NULL, NULL, NULL, 0, '2026-12-10T12:00:00Z', 'tile'\) ON CONFLICT\(id\) DO NOTHING;/,
    );
    assert.match(batch.sql, /VALUES \('osm:node\/888', 2, '/);
    assert.doesNotMatch(batch.sql, /UPDATE stops SET/);
  });
});
