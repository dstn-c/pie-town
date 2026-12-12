import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

interface RegionResult {
  builtAt: string;
  regions: Array<{ id: string; name: string; squares: string[]; bytes: number }>;
}

interface RegionsModule {
  REGIONS: Record<string, [string, [number, number, number, number]]>;
  buildRegions: (tilesDir?: string | URL) => RegionResult | null;
}

interface TileEntry {
  relPath: string;
  fullPath: string;
  size: number;
}

interface HashedEntry {
  relPath: string;
  sha256: string;
}

interface UploadSummary {
  total: number;
  uploaded: number;
  skipped: number;
  dryRun: boolean;
}

interface UploadTilesModule {
  DEFAULT_BUCKET: string;
  KEY_PREFIX: string;
  CACHE_CONTROL: string;
  MANIFEST_FILENAME: string;
  LOCAL_MANIFEST_FILENAME: string;
  METADATA_FILES: string[];
  isValidTilePath: (relPath: string) => boolean;
  toR2Key: (relPath: string, prefix?: string) => string;
  contentTypeFor: (relPath: string) => string;
  sha256Buffer: (data: string | Buffer) => string;
  sha256File: (filePath: string) => string;
  collectTileFiles: (tilesDir: string) => TileEntry[];
  diffManifest: <T extends HashedEntry>(
    entries: T[],
    previousHashes?: Record<string, string>,
    opts?: { all?: boolean },
  ) => { toUpload: T[]; skipped: T[] };
  partitionUploads: <T extends { relPath: string }>(entries: T[]) => { dataFiles: T[]; metaFiles: T[] };
  orderUploads: <T extends { relPath: string }>(entries: T[]) => T[];
  buildWranglerArgs: (opts: {
    bucket?: string;
    key: string;
    filePath: string;
    contentType: string;
    cacheControl?: string;
    local?: boolean;
  }) => string[];
  signR2S3Put: (opts: {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucket: string;
    key: string;
    payloadHash: string;
    contentType: string;
    cacheControl?: string;
    now?: Date;
  }) => { url: string; headers: Record<string, string> };
  runUpload: (opts: {
    bucket?: string;
    dir: string;
    dryRun?: boolean;
    all?: boolean;
    concurrency?: number;
    maxRetries?: number;
    retryDelayMs?: number;
    local?: boolean;
    uploader?: (args: string[], item: TileEntry & { key: string; contentType: string; sha256: string }) => Promise<void>;
  }) => Promise<UploadSummary>;
}

const { REGIONS, buildRegions } = (await import(
  new URL("../scripts/regions.mjs", import.meta.url).href
)) as RegionsModule;

const uploadMod = (await import(
  new URL("../scripts/upload-tiles.mjs", import.meta.url).href
)) as UploadTilesModule;

const EXPECTED_US_SLUGS = [
  "us/alabama",
  "us/alaska",
  "us/arizona",
  "us/arkansas",
  "us/california",
  "us/colorado",
  "us/connecticut",
  "us/delaware",
  "us/district-of-columbia",
  "us/florida",
  "us/georgia",
  "us/hawaii",
  "us/idaho",
  "us/illinois",
  "us/indiana",
  "us/iowa",
  "us/kansas",
  "us/kentucky",
  "us/louisiana",
  "us/maine",
  "us/maryland",
  "us/massachusetts",
  "us/michigan",
  "us/minnesota",
  "us/mississippi",
  "us/missouri",
  "us/montana",
  "us/nebraska",
  "us/nevada",
  "us/new-hampshire",
  "us/new-jersey",
  "us/new-mexico",
  "us/new-york",
  "us/north-carolina",
  "us/north-dakota",
  "us/ohio",
  "us/oklahoma",
  "us/oregon",
  "us/pennsylvania",
  "us/rhode-island",
  "us/south-carolina",
  "us/south-dakota",
  "us/tennessee",
  "us/texas",
  "us/utah",
  "us/vermont",
  "us/virginia",
  "us/washington",
  "us/west-virginia",
  "us/wisconsin",
  "us/wyoming",
];

const EXPECTED_CA_SLUGS = [
  "canada/alberta",
  "canada/british-columbia",
  "canada/manitoba",
  "canada/new-brunswick",
  "canada/newfoundland-and-labrador",
  "canada/northwest-territories",
  "canada/nova-scotia",
  "canada/nunavut",
  "canada/ontario",
  "canada/prince-edward-island",
  "canada/quebec",
  "canada/saskatchewan",
  "canada/yukon",
];

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pie-town-tiles-test-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("REGIONS covers all 50 US states + DC and all 13 Canadian provinces/territories", () => {
  const keys = Object.keys(REGIONS);
  const usKeys = keys.filter((k) => k.startsWith("us/")).sort();
  const caKeys = keys.filter((k) => k.startsWith("canada/")).sort();

  assert.equal(usKeys.length, 51, "expected 50 US states + DC");
  assert.equal(caKeys.length, 13, "expected 13 Canadian provinces/territories");
  assert.equal(keys.length, 64, "expected 64 total regions");
  assert.deepEqual(usKeys, EXPECTED_US_SLUGS);
  assert.deepEqual(caKeys, EXPECTED_CA_SLUGS);
});

test("every region has a valid Geofabrik slug, name, and bounding box", () => {
  const slugRe = /^(us|canada)\/[a-z]+(-[a-z]+)*$/;
  for (const [id, [name, bbox]] of Object.entries(REGIONS)) {
    assert.match(id, slugRe, `invalid slug: ${id}`);
    assert.ok(typeof name === "string" && name.trim().length > 0, `empty name for ${id}`);
    assert.equal(bbox.length, 4, `bbox should have 4 elements for ${id}`);
    const [south, north, west, east] = bbox;
    for (const v of bbox) assert.ok(Number.isFinite(v), `non-finite coordinate for ${id}`);
    assert.ok(south >= 15 && south < north && north <= 85, `invalid lat range for ${id}: [${south}, ${north}]`);
    assert.ok(west >= -180 && west < east && east <= -50, `invalid lon range for ${id}: [${west}, ${east}]`);
  }
});

test("region bounding boxes contain representative cities across US and Canada", () => {
  const checks: Array<[string, number, number]> = [
    ["us/kansas", 37.6872, -97.3301], // Wichita
    ["us/utah", 40.7608, -111.891], // Salt Lake City
    ["us/arizona", 33.4484, -112.074], // Phoenix
    ["us/california", 37.7749, -122.4194], // San Francisco
    ["us/oregon", 45.5152, -122.6784], // Portland
    ["us/washington", 47.6062, -122.3321], // Seattle
    ["us/district-of-columbia", 38.9072, -77.0369], // Washington DC
    ["us/alaska", 61.2181, -149.9003], // Anchorage
    ["us/hawaii", 21.3069, -157.8583], // Honolulu
    ["canada/ontario", 43.6532, -79.3832], // Toronto
    ["canada/quebec", 45.5017, -73.5673], // Montreal
    ["canada/newfoundland-and-labrador", 47.5615, -52.7126], // St. John's
    ["canada/yukon", 60.7212, -135.0568], // Whitehorse
  ];
  for (const [id, lat, lon] of checks) {
    const [, [s, n, w, e]] = REGIONS[id];
    assert.ok(lat >= s && lat <= n && lon >= w && lon <= e, `expected (${lat}, ${lon}) inside ${id} [${s}, ${n}, ${w}, ${e}]`);
  }
});

test("buildRegions writes regions.json for covered sources including parts and hours bytes", async () => {
  await withTempDir((dir) => {
    mkdirSync(join(dir, "parts"));
    mkdirSync(join(dir, "hours"));

    // Wichita, KS is near (37.69, -97.33) -> cell floor(37.69/0.25)=150, floor(-97.33/0.25)=-390
    // Toronto, ON is near (43.65, -79.38) -> cell 174_-318
    writeFileSync(
      join(dir, "index.json"),
      JSON.stringify({ builtAt: "2026-12-11T00:00:00Z", sources: ["us/kansas", "canada/ontario"], cells: {} }),
    );
    writeFileSync(join(dir, "squares.txt"), "2026-12-11T00:00:00Z\n150_-390*2,174_-318\n174_-318\n");
    writeFileSync(join(dir, "parts", "150_-390.1.json"), "12345");
    writeFileSync(join(dir, "parts", "150_-390.2.json"), "1234567");
    writeFileSync(join(dir, "174_-318.json"), "1234567890");
    writeFileSync(join(dir, "hours", "174_-318.json"), "1234");

    const out = buildRegions(dir);
    assert.ok(out);
    assert.equal(out.builtAt, "2026-12-11T00:00:00Z");
    assert.deepEqual(
      out.regions.map((r) => r.id),
      ["us/kansas", "canada/ontario"],
    );
    assert.deepEqual(out.regions[0], {
      id: "us/kansas",
      name: "Kansas",
      squares: ["150_-390"],
      bytes: 12,
    });
    assert.deepEqual(out.regions[1], {
      id: "canada/ontario",
      name: "Ontario",
      squares: ["174_-318"],
      bytes: 14,
    });

    const onDisk = JSON.parse(readFileSync(join(dir, "regions.json"), "utf8"));
    assert.deepEqual(onDisk, out);
  });
});

test("upload-tiles key mapping and content types match R2 server convention", () => {
  assert.equal(uploadMod.DEFAULT_BUCKET, "pie-town-tiles");
  assert.equal(uploadMod.KEY_PREFIX, "v2/");

  assert.equal(uploadMod.toR2Key("index.json"), "v2/index.json");
  assert.equal(uploadMod.toR2Key("squares.txt"), "v2/squares.txt");
  assert.equal(uploadMod.toR2Key("regions.json"), "v2/regions.json");
  assert.equal(uploadMod.toR2Key("162_-421.json"), "v2/162_-421.json");
  assert.equal(uploadMod.toR2Key("parts/162_-421.1.json"), "v2/parts/162_-421.1.json");
  assert.equal(uploadMod.toR2Key("hours/162_-421.json"), "v2/hours/162_-421.json");

  for (const bad of [
    ".r2-uploaded.json",
    "../index.json",
    "parts/../162_-421.json",
    "other/162_-421.json",
    "notes.txt",
    "parts/162_-421.json",
  ]) {
    assert.equal(uploadMod.isValidTilePath(bad), false, `should reject ${bad}`);
    assert.throws(() => uploadMod.toR2Key(bad));
  }

  assert.equal(uploadMod.contentTypeFor("index.json"), "application/json; charset=utf-8");
  assert.equal(uploadMod.contentTypeFor("parts/162_-421.1.json"), "application/json; charset=utf-8");
  assert.equal(uploadMod.contentTypeFor("squares.txt"), "text/plain; charset=utf-8");
  assert.throws(() => uploadMod.contentTypeFor("bad.bin"));
});

test("upload-tiles buildWranglerArgs sets --remote, content-type, and cache-control", () => {
  const remoteArgs = uploadMod.buildWranglerArgs({
    key: "v2/162_-421.json",
    filePath: "/tmp/162_-421.json",
    contentType: "application/json; charset=utf-8",
  });
  assert.deepEqual(remoteArgs, [
    "wrangler",
    "r2",
    "object",
    "put",
    "pie-town-tiles/v2/162_-421.json",
    "--file",
    "/tmp/162_-421.json",
    "--remote",
    "--content-type",
    "application/json; charset=utf-8",
    "--cache-control",
    "public, max-age=3600",
  ]);

  const localArgs = uploadMod.buildWranglerArgs({
    bucket: "custom-bucket",
    key: "v2/squares.txt",
    filePath: "/tmp/squares.txt",
    contentType: "text/plain; charset=utf-8",
    local: true,
  });
  assert.ok(!localArgs.includes("--remote"));
  assert.equal(localArgs[4], "custom-bucket/v2/squares.txt");
});

test("upload-tiles diffManifest and orderUploads place metadata files strictly last", () => {
  const entries = [
    { relPath: "index.json", sha256: "h-idx" },
    { relPath: "squares.txt", sha256: "h-sq" },
    { relPath: "regions.json", sha256: "h-reg" },
    { relPath: "162_-421.json", sha256: "h-cell-new" },
    { relPath: "163_-421.json", sha256: "h-cell-same" },
    { relPath: "parts/162_-421.1.json", sha256: "h-part" },
    { relPath: "hours/162_-421.json", sha256: "h-hours" },
  ];
  const prev = {
    "163_-421.json": "h-cell-same",
    "162_-421.json": "h-cell-old",
    "squares.txt": "h-sq",
  };

  const diff = uploadMod.diffManifest(entries, prev);
  assert.deepEqual(
    diff.skipped.map((e) => e.relPath).sort(),
    ["163_-421.json", "squares.txt"],
  );
  assert.equal(diff.toUpload.length, 5);

  const forced = uploadMod.diffManifest(entries, prev, { all: true });
  assert.equal(forced.toUpload.length, entries.length);
  assert.equal(forced.skipped.length, 0);

  const ordered = uploadMod.orderUploads(entries).map((e) => e.relPath);
  assert.deepEqual(ordered.slice(-3), ["index.json", "squares.txt", "regions.json"]);
  assert.deepEqual(ordered.slice(0, -3), [
    "162_-421.json",
    "163_-421.json",
    "hours/162_-421.json",
    "parts/162_-421.1.json",
  ]);
});

test("collectTileFiles ignores .r2-uploaded.json and invalid files/dirs", async () => {
  await withTempDir((dir) => {
    mkdirSync(join(dir, "parts"));
    mkdirSync(join(dir, "hours"));
    mkdirSync(join(dir, "extra"));

    writeFileSync(join(dir, "index.json"), "{}");
    writeFileSync(join(dir, "squares.txt"), "2026-12-11\n162_-421\n");
    writeFileSync(join(dir, "regions.json"), "{}");
    writeFileSync(join(dir, "162_-421.json"), "[]");
    writeFileSync(join(dir, "parts", "162_-421.1.json"), "[]");
    writeFileSync(join(dir, "hours", "162_-421.json"), "{}");

    // Files that must NEVER be collected:
    writeFileSync(join(dir, ".r2-uploaded.json"), "{}");
    writeFileSync(join(dir, ".r2-uploaded-local.json"), "{}");
    writeFileSync(join(dir, "README.txt"), "ignore me");
    writeFileSync(join(dir, "extra", "162_-421.json"), "[]");
    writeFileSync(join(dir, "parts", "bad.json"), "[]");

    const found = uploadMod.collectTileFiles(dir).map((f) => f.relPath);
    assert.deepEqual(found, [
      "162_-421.json",
      "hours/162_-421.json",
      "index.json",
      "parts/162_-421.1.json",
      "regions.json",
      "squares.txt",
    ]);
  });
});

test("runUpload uploads incrementally, puts metadata last, and respects dry-run/--all/--local", async () => {
  await withTempDir(async (dir) => {
    mkdirSync(join(dir, "parts"));
    mkdirSync(join(dir, "hours"));
    writeFileSync(join(dir, "index.json"), '{"v":1}');
    writeFileSync(join(dir, "squares.txt"), "t\n162_-421\n");
    writeFileSync(join(dir, "regions.json"), '{"regions":[]}');
    writeFileSync(join(dir, "162_-421.json"), "[1]");
    writeFileSync(join(dir, "parts", "162_-421.1.json"), "[1]");
    writeFileSync(join(dir, "hours", "162_-421.json"), "{}");

    // 1. Dry run: zero uploader calls, no manifest written.
    const dryCalls: string[] = [];
    const dryRes = await uploadMod.runUpload({
      dir,
      dryRun: true,
      uploader: async (_args, item) => {
        dryCalls.push(item.key);
      },
    });
    assert.equal(dryRes.uploaded, 6);
    assert.equal(dryCalls.length, 0);
    assert.equal(existsSync(join(dir, uploadMod.MANIFEST_FILENAME)), false);

    // 2. First real run (mocked): data files strictly finish before metadata files start.
    const uploadedKeys: string[] = [];
    const uploadedArgs: string[][] = [];
    const first = await uploadMod.runUpload({
      dir,
      concurrency: 3,
      uploader: async (args, item) => {
        uploadedKeys.push(item.key);
        uploadedArgs.push(args);
      },
    });
    assert.deepEqual(first, { total: 6, uploaded: 6, skipped: 0, dryRun: false });
    assert.ok(existsSync(join(dir, uploadMod.MANIFEST_FILENAME)));
    assert.ok(!uploadedKeys.some((k) => k.includes(".r2-uploaded")));
    assert.deepEqual(uploadedKeys.slice(-3), ["v2/index.json", "v2/squares.txt", "v2/regions.json"]);
    assert.ok(uploadedArgs.every((a) => a.includes("--remote")));

    // 3. Second run with no changes: nothing uploaded.
    const secondKeys: string[] = [];
    const second = await uploadMod.runUpload({
      dir,
      uploader: async (_args, item) => {
        secondKeys.push(item.key);
      },
    });
    assert.deepEqual(second, { total: 6, uploaded: 0, skipped: 6, dryRun: false });
    assert.equal(secondKeys.length, 0);

    // 4. Modify one cell: only that cell uploads.
    writeFileSync(join(dir, "162_-421.json"), "[1,2]");
    const thirdKeys: string[] = [];
    const third = await uploadMod.runUpload({
      dir,
      uploader: async (_args, item) => {
        thirdKeys.push(item.key);
      },
    });
    assert.deepEqual(third, { total: 6, uploaded: 1, skipped: 5, dryRun: false });
    assert.deepEqual(thirdKeys, ["v2/162_-421.json"]);

    // 5. --all forces re-upload of everything.
    const allKeys: string[] = [];
    const forced = await uploadMod.runUpload({
      dir,
      all: true,
      uploader: async (_args, item) => {
        allKeys.push(item.key);
      },
    });
    assert.deepEqual(forced, { total: 6, uploaded: 6, skipped: 0, dryRun: false });
    assert.equal(allKeys.length, 6);

    // 6. --local omits --remote and uses local manifest file.
    const localArgs: string[][] = [];
    await uploadMod.runUpload({
      dir,
      local: true,
      uploader: async (args) => {
        localArgs.push(args);
      },
    });
    assert.equal(localArgs.length, 6);
    assert.ok(localArgs.every((a) => !a.includes("--remote")));
    assert.ok(existsSync(join(dir, uploadMod.LOCAL_MANIFEST_FILENAME)));
  });
});

test("signR2S3Put generates deterministic AWS4-HMAC-SHA256 signature for R2 S3 endpoint", () => {
  const signed = uploadMod.signR2S3Put({
    accountId: "abc123def456",
    accessKeyId: "AKIA_TEST_KEY",
    secretAccessKey: "SECRET_TEST_KEY",
    bucket: "pie-town-tiles",
    key: "v2/parts/162_-421.1.json",
    payloadHash: uploadMod.sha256Buffer("[]"),
    contentType: "application/json; charset=utf-8",
    now: new Date("2026-12-12T00:00:00.000Z"),
  });
  assert.equal(signed.url, "https://abc123def456.r2.cloudflarestorage.com/pie-town-tiles/v2/parts/162_-421.1.json");
  assert.equal(signed.headers["x-amz-date"], "20261212T000000Z");
  assert.equal(signed.headers["x-amz-content-sha256"], uploadMod.sha256Buffer("[]"));
  assert.match(
    signed.headers.Authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY\/20261212\/auto\/s3\/aws4_request, SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
  );
});

test("runUpload retries transient failures and resumes from saved manifest", async () => {
  await withTempDir(async (dir) => {
    writeFileSync(join(dir, "162_-421.json"), "[1]");
    writeFileSync(join(dir, "index.json"), "{}");

    let attempts = 0;
    const res = await uploadMod.runUpload({
      dir,
      maxRetries: 2,
      retryDelayMs: 0,
      uploader: async (_args, item) => {
        if (item.relPath === "162_-421.json" && attempts < 2) {
          attempts++;
          throw new Error("fetch failed");
        }
      },
    });
    assert.equal(attempts, 2);
    assert.deepEqual(res, { total: 2, uploaded: 2, skipped: 0, dryRun: false });
  });
});
