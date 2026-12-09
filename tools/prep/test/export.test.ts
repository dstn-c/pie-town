import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertValidRouteData,
  deviceFileName,
  deviceRoutesDir,
  parseDeviceFileName,
  pickNewest,
  prepareExport,
  RouteDataError,
  serializeRouteData,
  validateRouteData,
} from "../src/export.ts";
import type { Poi, RouteData } from "../src/schema.ts";

function poi(over: Partial<Poi> = {}): Poi {
  return {
    id: "osm:node/1",
    name: "Atlantic City Mercantile",
    category: "food",
    lat: 42.49,
    lon: -108.73,
    routeMile: 1612.4,
    detourM: 120,
    tz: "America/Denver",
    hours: "Mo-Su 11:00-20:00",
    hoursSource: "phone_call",
    hoursVerifiedAt: "2027-05-10",
    notes: "Cash preferred",
    lastStatus: null,
    ...over,
  };
}

function route(over: Partial<RouteData> = {}): RouteData {
  return {
    routeId: "tour-divide-2027",
    version: 3,
    generatedAt: "2027-05-20T00:00:00Z",
    timezoneStrategy: "per-poi",
    pois: [
      poi({ id: "osm:node/1", routeMile: 10 }),
      poi({ id: "osm:way/2#water", category: "water", routeMile: 10, hours: null, hoursSource: null, hoursVerifiedAt: null, notes: null }),
      poi({ id: "osm:node/3", routeMile: 25.5 }),
    ],
    ...over,
  };
}

const errorsOf = (d: unknown) => validateRouteData(d).errors;

test("the §6 example and a valid route pass", () => {
  assert.deepEqual(validateRouteData(route()), { errors: [], warnings: [] });
  assert.deepEqual(errorsOf(route({ pois: [] })), []);
  assert.doesNotThrow(() => assertValidRouteData(route()));
});

test("top-level fields are checked", () => {
  assert.deepEqual(errorsOf(null), ["root: expected an object"]);
  assert.match(errorsOf(route({ routeId: "Tour Divide" }))[0], /^routeId/);
  assert.match(errorsOf(route({ version: 0 }))[0], /^version/);
  assert.match(errorsOf(route({ version: 1.5 }))[0], /^version/);
  assert.match(errorsOf(route({ generatedAt: "2027-05-20" }))[0], /^generatedAt/);
  assert.match(errorsOf(route({ generatedAt: "2027-02-30T00:00:00Z" }))[0], /^generatedAt/);
  assert.deepEqual(errorsOf(route({ generatedAt: "2027-05-20T00:00:00.123Z" })), []);
  assert.match(errorsOf({ ...route(), timezoneStrategy: "utc" })[0], /^timezoneStrategy/);
  assert.deepEqual(errorsOf({ ...route(), pois: {} }), ["pois: expected an array"]);
});

test("POI fields and types are checked", () => {
  const bad = (over: Record<string, unknown>) => errorsOf(route({ pois: [{ ...poi(), ...over } as Poi] }));
  assert.match(bad({ id: "" })[0], /id must be/);
  assert.match(bad({ name: null })[0], /name must be a string/);
  assert.match(bad({ category: "beer" })[0], /unknown category/);
  assert.match(bad({ lat: 91 })[0], /lat out of range/);
  assert.match(bad({ lon: "x" })[0], /lon out of range/);
  assert.match(bad({ routeMile: -1 })[0], /routeMile/);
  assert.match(bad({ routeMile: Number.NaN })[0], /routeMile/);
  assert.match(bad({ detourM: null })[0], /detourM/);
  assert.match(bad({ tz: "" })[0], /tz must be/);
  assert.match(bad({ hours: 5 })[0], /hours must be/);
  assert.match(bad({ hoursSource: "google" })[0], /unknown hoursSource/);
  assert.match(bad({ hoursVerifiedAt: "2027-13-01" })[0], /hoursVerifiedAt/);
  assert.match(bad({ notes: 1 })[0], /notes must be/);
  assert.match(bad({ lastStatus: "open" })[0], /lastStatus must be null/);

  const missing = { ...poi() } as Record<string, unknown>;
  delete missing.notes;
  assert.match(errorsOf(route({ pois: [missing as unknown as Poi] }))[0], /missing "notes"/);
});

test("POIs must be sorted by routeMile with unique ids", () => {
  const unsorted = route({ pois: [poi({ id: "a", routeMile: 5 }), poi({ id: "b", routeMile: 4 })] });
  assert.match(errorsOf(unsorted)[0], /\(b\): not sorted by routeMile \(4 after 5\)/);
  const dup = route({ pois: [poi({ id: "a", routeMile: 1 }), poi({ id: "a", routeMile: 2 })] });
  assert.deepEqual(errorsOf(dup), ["pois[1] (a): duplicate id"]);
});

test("unknown keys and hoursSource without hours are warnings, not errors", () => {
  const v = validateRouteData({ ...route({ pois: [{ ...poi({ hours: null }), extra: 1 } as Poi] }), comment: "x" });
  assert.deepEqual(v.errors, []);
  assert.deepEqual(v.warnings, [
    'root: unknown key "comment" (not in PLAN.md §6)',
    'pois[0] (osm:node/1): hoursSource "phone_call" without hours',
    'pois: unknown key "extra" (not in PLAN.md §6)',
  ]);
});

test("error list is capped", () => {
  const pois = Array.from({ length: 80 }, (_, i) => poi({ id: `p${i}`, routeMile: i, category: "x" as Poi["category"] }));
  const errs = errorsOf(route({ pois }));
  assert.equal(errs.length, 51);
  assert.equal(errs.at(-1), "… more errors omitted");
});

test("assertValidRouteData throws RouteDataError listing the problems", () => {
  assert.throws(
    () => assertValidRouteData(route({ version: -1 })),
    (e: unknown) => e instanceof RouteDataError && e.errors.length === 1 && /version/.test(e.message),
  );
});

test("device file names", () => {
  assert.equal(deviceFileName("tour-divide-2027", 3), "tour-divide-2027.v3.json");
  assert.throws(() => deviceFileName("Tour", 3));
  assert.throws(() => deviceFileName("t", 0));
  assert.deepEqual(parseDeviceFileName("tour-divide-2027.v12.json"), { routeId: "tour-divide-2027", version: 12 });
  for (const n of ["tour.v0.json", "tour.v01.json", "tour.json", "tour.v3.json.tmp", "Tour.v3.json", "tour.v3.json.gz"])
    assert.equal(parseDeviceFileName(n), null, n);
  assert.equal(deviceRoutesDir("com.example.x"), "/sdcard/Android/data/com.example.x/files/routes");
});

test("serialize: pretty or compact, newline-terminated, round-trips", () => {
  const d = route();
  const pretty = serializeRouteData(d);
  const compact = serializeRouteData(d, { compact: true });
  assert.ok(pretty.endsWith("}\n") && compact.endsWith("}\n"));
  assert.ok(pretty.includes('\n  "routeId"'));
  assert.equal(compact.split("\n").length, 2);
  assert.deepEqual(JSON.parse(compact), d);
  assert.deepEqual(JSON.parse(pretty), d);
});

test("prepareExport returns name, sizes and warnings; rejects invalid data", () => {
  const exp = prepareExport(route(), { compact: true });
  assert.equal(exp.fileName, "tour-divide-2027.v3.json");
  assert.equal(exp.bytes, Buffer.byteLength(exp.text));
  assert.ok(exp.gzipBytes > 0 && exp.gzipBytes < exp.bytes);
  assert.deepEqual(exp.warnings, []);
  assert.throws(() => prepareExport(route({ timezoneStrategy: "x" as "per-poi" })), RouteDataError);
});

test("pickNewest: highest valid version whose name matches its contents", () => {
  const f = (fileName: string, data: unknown) => ({ fileName, data });
  const v2 = f("td.v2.json", route({ routeId: "td", version: 2 }));
  const v3 = f("td.v3.json", route({ routeId: "td", version: 3 }));
  const v4broken = f("td.v4.json", route({ routeId: "td", version: 4, pois: [poi({ category: "x" as Poi["category"] })] }));
  const v5unreadable = f("td.v5.json", undefined);
  const v6misnamed = f("td.v6.json", route({ routeId: "td", version: 7 }));
  const other = f("other.v9.json", route({ routeId: "other", version: 9 }));
  const tmp = f("td.v8.json.tmp", route({ routeId: "td", version: 8 }));

  assert.equal(pickNewest([v2, v3, v4broken, v5unreadable, v6misnamed, other, tmp], "td"), v3);
  assert.equal(pickNewest([v3, v2], "td"), v3);
  assert.equal(pickNewest([v4broken, other], "td"), null);
  assert.equal(pickNewest([], "td"), null);
});

test("export-cli validates and stages the device file", () => {
  const dir = mkdtempSync(join(tmpdir(), "pie-town-export-"));
  const cli = fileURLToPath(new URL("../src/export-cli.ts", import.meta.url));
  const run = (args: string[]) =>
    execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", cli, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const src = join(dir, "td.json");
  writeFileSync(src, serializeRouteData(route({ routeId: "td", version: 4 })));
  const stage = join(dir, "device");
  const out = run([src, "--stage-dir", stage]).trim().split("\n").at(-1)!;
  assert.equal(out, join(stage, "td.v4.json"));
  const staged = readFileSync(out, "utf8");
  assert.equal(staged.split("\n").length, 2, "compact by default");
  assert.deepEqual(JSON.parse(staged), route({ routeId: "td", version: 4 }));

  assert.equal(run([src, "--check"]).trim(), "td.v4.json");

  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify(route({ version: 0 })));
  assert.throws(() => run([bad, "--check"]), (e: { status?: number; stderr?: string }) => e.status === 1 && /version/.test(e.stderr ?? ""));
});
