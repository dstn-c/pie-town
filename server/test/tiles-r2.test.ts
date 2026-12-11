// Tests for R2-backed /tiles/v2/* serving, strict path validation, ETag/304/HEAD,
// ASSETS fallback, and server-side tile reads in lookup and route import.
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestPost as importPost } from "../functions/papi/routes/[routeId]/import.ts";
import { onRequestGet as lookupGet } from "../functions/papi/stops/lookup.ts";
import { onRequestGet as tilesGet, onRequestHead as tilesHead } from "../functions/tiles/v2/[[path]].ts";
import { getTileText, isValidTilePath, TILE_CACHE_CONTROL, TILE_R2_PREFIX, tileR2Key } from "../src/tiles.ts";
import { cellOf, TILE_FORMAT } from "../src/verify.ts";
import { testDb } from "./d1.ts";

const TZ = "America/Denver";
const LAT = 40.58;
const LON = -105.08;
const CELL = cellOf(LAT, LON);

const SAMPLE_TILE = JSON.stringify([
  [
    "n",
    11,
    LAT,
    LON,
    {
      amenity: "cafe",
      name: "Bean There",
      opening_hours: "Mo-Su 07:00-15:00",
      phone: "+1-970-555-0101",
      website: "https://beanthere.example.com",
      "addr:city": "Fort Collins",
    },
    6,
    TZ,
  ],
]);

interface MockR2Entry {
  body: string;
  etag?: string;
  httpEtag?: string;
}

function mockR2(objects: Record<string, string | MockR2Entry>) {
  const getCalls: string[] = [];
  const headCalls: string[] = [];
  const toEntry = (v: string | MockR2Entry): MockR2Entry => (typeof v === "string" ? { body: v } : v);
  const toMeta = (key: string, e: MockR2Entry) => {
    const bytes = new TextEncoder().encode(e.body);
    const etag = e.etag ?? `etag-${key}`;
    return {
      key,
      size: bytes.byteLength,
      etag,
      httpEtag: e.httpEtag ?? `"${etag}"`,
      writeHttpMetadata(_headers: Headers) {},
    };
  };
  const TILES = {
    get: async (key: string) => {
      getCalls.push(key);
      if (!(key in objects)) return null;
      const e = toEntry(objects[key]);
      const bytes = new TextEncoder().encode(e.body);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
      return {
        ...toMeta(key, e),
        body: stream,
        text: async () => e.body,
      };
    },
    head: async (key: string) => {
      headCalls.push(key);
      if (!(key in objects)) return null;
      return toMeta(key, toEntry(objects[key]));
    },
  } as unknown as R2Bucket;
  return { TILES, getCalls, headCalls };
}

function mockAssets(files: Record<string, string>) {
  const requested: string[] = [];
  const ASSETS = {
    fetch: async (input: RequestInfo | URL) => {
      const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
      requested.push(u.pathname);
      if (!(u.pathname in files)) return new Response("Not found", { status: 404 });
      const ct = u.pathname.endsWith(".txt") ? "text/plain; charset=utf-8" : "application/json; charset=utf-8";
      return new Response(files[u.pathname], { status: 200, headers: { "content-type": ct } });
    },
  } as unknown as Fetcher;
  return { ASSETS, requested };
}

function callTiles(env: any, pathParam: string | string[] | undefined, method: "GET" | "HEAD" = "GET", headers?: HeadersInit) {
  const rel = Array.isArray(pathParam) ? pathParam.join("/") : (pathParam ?? "");
  const request = new Request(`https://pietown.bike/tiles/v2/${rel}`, { method, headers });
  const handler = method === "HEAD" ? tilesHead : tilesGet;
  return handler({ env, params: { path: pathParam }, request } as any) as Promise<Response>;
}

test("path validation allows exact v2 tile paths and rejects traversal / invalid names", () => {
  assert.equal(TILE_R2_PREFIX, "v2/");
  assert.equal(tileR2Key("index.json"), "v2/index.json");

  const valid = [
    "index.json",
    "squares.txt",
    "regions.json",
    "162_-421.json",
    "-12_34.json",
    "0_0.json",
    "parts/162_-421.0.json",
    "parts/-12_34.12.json",
    "hours/162_-421.json",
  ];
  for (const p of valid) assert.ok(isValidTilePath(p), `expected valid: ${p}`);

  const invalid = [
    "",
    "../secret.json",
    "../../etc/passwd",
    "parts/../index.json",
    "parts/../../etc/passwd",
    "parts\\162_-421.0.json",
    "162_-421.json\\..\\secret",
    "%2e%2e/index.json",
    "/index.json",
    "index.json/",
    "parts//162_-421.0.json",
    ".r2-uploaded.json",
    "other.json",
    "12345_1.json",
    "parts/162_-421.json",
    "hours/162_-421.0.json",
    "v2/index.json",
  ];
  for (const p of invalid) assert.ok(!isValidTilePath(p), `expected invalid: ${p}`);
});

test("R2 hit serves JSON and TXT with CORS, Cache-Control, Content-Type, and ETag", async () => {
  const { TILES, getCalls } = mockR2({
    "v2/index.json": { body: '{"cells":1}', etag: "abc123" },
    "v2/squares.txt": { body: "162_-421\n", etag: "sq456" },
    "v2/regions.json": { body: '[{"id":"us/colorado"}]', etag: "reg1" },
    "v2/parts/162_-421.0.json": { body: "[]", etag: "part0" },
    "v2/hours/162_-421.json": { body: "{}", etag: "hrs1" },
  });
  const { ASSETS, requested } = mockAssets({});

  const idx = await callTiles({ TILES, ASSETS }, ["index.json"]);
  assert.equal(idx.status, 200);
  assert.equal(idx.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(idx.headers.get("cache-control"), TILE_CACHE_CONTROL);
  assert.equal(idx.headers.get("access-control-allow-origin"), "*");
  assert.equal(idx.headers.get("etag"), '"abc123"');
  assert.equal(await idx.text(), '{"cells":1}');

  const sq = await callTiles({ TILES, ASSETS }, ["squares.txt"]);
  assert.equal(sq.status, 200);
  assert.equal(sq.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(sq.headers.get("cache-control"), TILE_CACHE_CONTROL);
  assert.equal(sq.headers.get("access-control-allow-origin"), "*");
  assert.equal(sq.headers.get("etag"), '"sq456"');
  assert.equal(await sq.text(), "162_-421\n");

  const part = await callTiles({ TILES, ASSETS }, ["parts", "162_-421.0.json"]);
  assert.equal(part.status, 200);
  assert.equal(await part.text(), "[]");

  const hours = await callTiles({ TILES, ASSETS }, ["hours", "162_-421.json"]);
  assert.equal(hours.status, 200);
  assert.equal(await hours.text(), "{}");

  assert.deepEqual(getCalls, [
    "v2/index.json",
    "v2/squares.txt",
    "v2/parts/162_-421.0.json",
    "v2/hours/162_-421.json",
  ]);
  assert.deepEqual(requested, [], "ASSETS must not be touched on R2 hits");
});

test("ETag If-None-Match returns 304 Not Modified on exact, weak, and list matches", async () => {
  const { TILES } = mockR2({
    "v2/index.json": { body: '{"ok":true}', etag: "deadbeef" },
  });

  for (const inm of ['"deadbeef"', 'W/"deadbeef"', '"other", "deadbeef"', "*"]) {
    const res = await callTiles({ TILES }, ["index.json"], "GET", { "if-none-match": inm });
    assert.equal(res.status, 304, `expected 304 for If-None-Match: ${inm}`);
    assert.equal(res.headers.get("etag"), '"deadbeef"');
    assert.equal(res.headers.get("cache-control"), TILE_CACHE_CONTROL);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(await res.text(), "");
  }

  const miss = await callTiles({ TILES }, ["index.json"], "GET", { "if-none-match": '"different"' });
  assert.equal(miss.status, 200);
  assert.equal(await miss.text(), '{"ok":true}');
});

test("HEAD uses R2 head(), supports 304, and returns empty body on both R2 and ASSETS fallback", async () => {
  const { TILES, headCalls, getCalls } = mockR2({
    "v2/squares.txt": { body: "162_-421\n", etag: "h1" },
  });
  const { ASSETS, requested } = mockAssets({
    "/tiles/v2/regions.json": '{"regions":[]}',
  });

  const r2Head = await callTiles({ TILES, ASSETS }, ["squares.txt"], "HEAD");
  assert.equal(r2Head.status, 200);
  assert.equal(r2Head.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(r2Head.headers.get("cache-control"), TILE_CACHE_CONTROL);
  assert.equal(r2Head.headers.get("access-control-allow-origin"), "*");
  assert.equal(r2Head.headers.get("etag"), '"h1"');
  assert.equal(r2Head.headers.get("content-length"), "9");
  assert.equal(await r2Head.text(), "");
  assert.deepEqual(headCalls, ["v2/squares.txt"]);
  assert.deepEqual(getCalls, []);

  const r2Head304 = await callTiles({ TILES, ASSETS }, ["squares.txt"], "HEAD", { "if-none-match": '"h1"' });
  assert.equal(r2Head304.status, 304);
  assert.equal(await r2Head304.text(), "");

  const assetHead = await callTiles({ TILES, ASSETS }, ["regions.json"], "HEAD");
  assert.equal(assetHead.status, 200);
  assert.equal(assetHead.headers.get("access-control-allow-origin"), "*");
  assert.equal(assetHead.headers.get("cache-control"), TILE_CACHE_CONTROL);
  assert.equal(await assetHead.text(), "");
  assert.deepEqual(requested, ["/tiles/v2/regions.json"]);
});

test("falls back cleanly to ASSETS when R2 misses or is unbound, and 404s when both miss", async () => {
  const { ASSETS, requested } = mockAssets({
    [`/tiles/v${TILE_FORMAT}/${CELL}.json`]: SAMPLE_TILE,
  });

  // 1. TILES unbound (local dev)
  const unbound = await callTiles({ ASSETS }, [`${CELL}.json`]);
  assert.equal(unbound.status, 200);
  assert.equal(unbound.headers.get("access-control-allow-origin"), "*");
  assert.equal(unbound.headers.get("cache-control"), TILE_CACHE_CONTROL);
  assert.equal(await unbound.text(), SAMPLE_TILE);

  // 2. TILES bound, key missing in R2 -> falls back to ASSETS
  const { TILES, getCalls } = mockR2({});
  const missedR2 = await callTiles({ TILES, ASSETS }, [`${CELL}.json`]);
  assert.equal(missedR2.status, 200);
  assert.equal(await missedR2.text(), SAMPLE_TILE);
  assert.deepEqual(getCalls, [`v2/${CELL}.json`]);
  assert.deepEqual(requested, [`/tiles/v${TILE_FORMAT}/${CELL}.json`, `/tiles/v${TILE_FORMAT}/${CELL}.json`]);

  // 3. Missing in both R2 and ASSETS -> 404
  const missingBoth = await callTiles({ TILES, ASSETS }, ["0_0.json"]);
  assert.equal(missingBoth.status, 404);

  // 4. Neither TILES nor ASSETS bound -> 404
  const missingAll = await callTiles({}, ["0_0.json"]);
  assert.equal(missingAll.status, 404);
});

test("invalid and traversal paths are rejected without touching R2 or ASSETS", async () => {
  const { TILES, getCalls, headCalls } = mockR2({ "v2/index.json": "{}" });
  const { ASSETS, requested } = mockAssets({ "/tiles/v2/index.json": "{}" });

  const badParams: Array<string | string[] | undefined> = [
    undefined,
    "",
    [".."],
    ["..", "secret.json"],
    ["parts", "..", "index.json"],
    ["parts\\162_-421.0.json"],
    [".r2-uploaded.json"],
    ["arbitrary.json"],
    ["hours", "162_-421.0.json"],
  ];

  for (const p of badParams) {
    const g = await callTiles({ TILES, ASSETS }, p, "GET");
    assert.equal(g.status, 404, `GET should reject ${JSON.stringify(p)}`);
    const h = await callTiles({ TILES, ASSETS }, p, "HEAD");
    assert.equal(h.status, 404, `HEAD should reject ${JSON.stringify(p)}`);
    assert.equal(await h.text(), "");
  }

  assert.equal(await getTileText({ TILES, ASSETS }, "../index.json", "https://pietown.bike/"), null);
  assert.deepEqual(getCalls, []);
  assert.deepEqual(headCalls, []);
  assert.deepEqual(requested, []);
});

test("lookup and route import read stop-map tiles from R2 first with ASSETS fallback", async () => {
  const { db, d1 } = testDb();
  db.exec(`
    INSERT INTO users (id, provider, provider_id, tag, created_at, trusted)
    VALUES (1, 'strava', 'h1:1', 'Rider 0001', '2026-01-01T00:00:00Z', 0);
    INSERT INTO routes (id, name, race_start, race_days, current_version, changed_since, owner_id)
    VALUES ('test-route', 'Test Route', '2027-06-01', 5, 0, 0, 1);
  `);
  const user = { id: 1, provider: "strava", provider_id: "h1:1", tag: "Rider 0001", tokens: null, trusted: 0 };

  // R2 has the tile; ASSETS is empty (must not be needed).
  const { TILES, getCalls } = mockR2({ [`v2/${CELL}.json`]: SAMPLE_TILE });
  const { ASSETS: emptyAssets, requested: emptyReqs } = mockAssets({});

  // 1. GET /papi/stops/lookup reads from R2
  const lookupRes = await lookupGet({
    env: { DB: d1, TILES, ASSETS: emptyAssets },
    data: { user },
    request: new Request(`https://pietown.bike/papi/stops/lookup?id=${encodeURIComponent("osm:node/11")}&lat=${LAT}&lon=${LON}`),
  } as any);
  assert.equal(lookupRes.status, 200);
  const lookupBody = (await lookupRes.json()) as any;
  assert.equal(lookupBody.inDb, false);
  assert.equal(lookupBody.stop.name, "Bean There");
  assert.equal(lookupBody.phone, "+1-970-555-0101");
  assert.equal(lookupBody.town, "Fort Collins");
  assert.deepEqual(emptyReqs, []);

  // 2. POST /papi/routes/:routeId/import reads from R2
  const importRes = await importPost({
    env: { DB: d1, TILES, ASSETS: emptyAssets },
    data: { user },
    params: { routeId: "test-route" },
    request: new Request("https://pietown.bike/papi/routes/test-route/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cell: CELL, entries: [{ id: "osm:node/11", routeMile: 12.5, detourM: 35 }] }),
    }),
  } as any);
  assert.equal(importRes.status, 200);
  const importBody = (await importRes.json()) as any;
  assert.equal(importBody.ok, true);
  assert.equal(importBody.placed, 1);
  assert.deepEqual(getCalls, [`v2/${CELL}.json`, `v2/${CELL}.json`]);
  assert.deepEqual(emptyReqs, []);

  // 3. Import falls back to ASSETS when R2 misses
  const { TILES: emptyR2 } = mockR2({});
  const { ASSETS: fallbackAssets, requested: fallbackReqs } = mockAssets({
    [`/tiles/v${TILE_FORMAT}/${CELL}.json`]: SAMPLE_TILE,
  });
  const fallbackImport = await importPost({
    env: { DB: d1, TILES: emptyR2, ASSETS: fallbackAssets },
    data: { user },
    params: { routeId: "test-route" },
    request: new Request("https://pietown.bike/papi/routes/test-route/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cell: CELL, entries: [{ id: "osm:node/11#p2", routeMile: 55, detourM: 10 }] }),
    }),
  } as any);
  assert.equal(fallbackImport.status, 200);
  assert.deepEqual(fallbackReqs, [`/tiles/v${TILE_FORMAT}/${CELL}.json`]);

  // 4. Lookup enriches an existing D1 stop from R2 even when ASSETS is absent
  const enrichedRes = await lookupGet({
    env: { DB: d1, TILES },
    data: { user },
    request: new Request(`https://pietown.bike/papi/stops/lookup?id=${encodeURIComponent("osm:node/11")}`),
  } as any);
  assert.equal(enrichedRes.status, 200);
  const enrichedBody = (await enrichedRes.json()) as any;
  assert.equal(enrichedBody.inDb, true);
  assert.equal(enrichedBody.phone, "+1-970-555-0101");
  assert.equal(enrichedBody.website, "https://beanthere.example.com");
  assert.equal(enrichedBody.town, "Fort Collins");
});
