import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildQuery, fetchPois, runQuery } from "../src/overpass.ts";

const pts = [
  { lat: 45, lon: -110 },
  { lat: 45.1, lon: -110 },
];

function fakeFetch(responses: Array<{ status: number; body: string }>) {
  const calls: string[] = [];
  const impl = (async (_url: string, init: RequestInit) => {
    calls.push(String(init.body));
    const r = responses.shift();
    if (!r) throw new Error("no more fake responses");
    return new Response(r.body, { status: r.status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const ok = (elements: unknown[]) => ({ status: 200, body: JSON.stringify({ elements }) });
const noSleep = async () => {};

test("buildQuery uses a polyline around filter for every tag group", () => {
  const q = buildQuery(pts, 1100);
  assert.match(q, /^\[out:json\]\[timeout:180\];/);
  assert.equal(q.match(/nwr\(around:1100,45\.00000,-110\.00000,45\.10000,-110\.00000\)/g)!.length, 4);
  assert.match(q, /natural=spring/);
  assert.match(q, /out center tags;/);
});

test("runQuery retries on 429/504 and caches the response", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "prep-cache-"));
  const el = { type: "node", id: 1, lat: 45, lon: -110, tags: { amenity: "cafe" } };
  const f = fakeFetch([{ status: 429, body: "slow down" }, { status: 504, body: "" }, ok([el])]);
  const waits: number[] = [];
  const opts = { cacheDir, fetchImpl: f.impl, sleep: async (ms: number) => void waits.push(ms) };

  assert.deepEqual(await runQuery("Q", opts), [el]);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(waits, [5000, 15000]);
  assert.equal(f.calls[0], "data=Q");
  assert.equal(readdirSync(cacheDir).length, 1);

  // Second run is served from the cache, including in offline mode.
  assert.deepEqual(await runQuery("Q", { ...opts, offline: true }), [el]);
  assert.equal(f.calls.length, 3);
  await assert.rejects(runQuery("OTHER", { ...opts, offline: true }), /cache miss/);
});

test("runQuery fails fast on 400 and on Overpass runtime errors", async () => {
  await assert.rejects(
    runQuery("Q", { fetchImpl: fakeFetch([{ status: 400, body: "parse error" }]).impl, sleep: noSleep }),
    /HTTP 400: parse error/,
  );
  await assert.rejects(
    runQuery("Q", {
      fetchImpl: fakeFetch([{ status: 200, body: JSON.stringify({ elements: [], remark: "runtime error: Query timed out" }) }]).impl,
      sleep: noSleep,
    }),
    /Query timed out/,
  );
  await assert.rejects(
    runQuery("Q", { fetchImpl: fakeFetch(Array(3).fill({ status: 503, body: "" })).impl, sleep: noSleep, maxAttempts: 3 }),
    /after 3 attempts \(HTTP 503\)/,
  );
});

test("fetchPois merges elements returned by overlapping chunks", async () => {
  const a = { type: "node", id: 1, lat: 45, lon: -110 };
  const b = { type: "way", id: 1, center: { lat: 45.1, lon: -110 } };
  const f = fakeFetch([ok([a, b]), ok([b])]);
  const els = await fetchPois([pts, pts.slice().reverse()], 1000, { fetchImpl: f.impl, sleep: noSleep });
  assert.equal(els.length, 2);
  assert.equal(f.calls.length, 2);
});

test("runQuery throws (and caches nothing) when Overpass returns an error as HTTP 200", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "prep-cache-"));
  for (const body of [
    JSON.stringify({ error: "Your queries are permanently banned from overpass-api.de." }),
    JSON.stringify({ remark: "You are banned: quota exceeded" }),
    JSON.stringify({ version: 0.6 }),
    "<html>Too busy</html>",
  ]) {
    await assert.rejects(
      runQuery(body, { cacheDir, fetchImpl: fakeFetch([{ status: 200, body }]).impl, sleep: noSleep }),
      /Overpass/,
    );
  }
  assert.equal(readdirSync(cacheDir).length, 0);
});
