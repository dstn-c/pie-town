import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { downloadRegion, formatPresets, PRESETS } from "../src/osm-extract.ts";

const REGION_RE = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;
const PREP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

test("PRESETS preserves tour-divide intact", () => {
  assert.deepEqual(PRESETS["tour-divide"], [
    "canada/alberta",
    "canada/british-columbia",
    "us/montana",
    "us/idaho",
    "us/wyoming",
    "us/colorado",
    "us/new-mexico",
  ]);
});

test("PRESETS includes verified North America regional presets", () => {
  assert.deepEqual(PRESETS["western-us"], [
    "canada/british-columbia",
    "canada/alberta",
    "us/washington",
    "us/oregon",
    "us/california",
    "us/nevada",
    "us/idaho",
    "us/montana",
    "us/wyoming",
    "us/utah",
    "us/arizona",
    "us/colorado",
    "us/new-mexico",
  ]);
  assert.deepEqual(PRESETS["pacific-coast"], [
    "canada/british-columbia",
    "us/washington",
    "us/oregon",
    "us/california",
  ]);
  assert.deepEqual(PRESETS["southwest"], [
    "us/utah",
    "us/arizona",
    "us/colorado",
    "us/new-mexico",
  ]);
  assert.deepEqual(PRESETS["colorado-trail"], ["us/colorado"]);
});

test("every preset has non-empty unique regions matching Geofabrik path format", () => {
  for (const [name, regions] of Object.entries(PRESETS)) {
    assert.ok(regions.length > 0, `preset ${name} should not be empty`);
    assert.equal(new Set(regions).size, regions.length, `preset ${name} has duplicate regions`);
    for (const region of regions) {
      assert.match(region, REGION_RE, `preset ${name} has invalid region "${region}"`);
    }
  }
});

test("downloadRegion rejects invalid region strings before network or disk I/O", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pie-town-extract-"));
  try {
    for (const bad of [
      "",
      "../etc/passwd",
      "/us/montana",
      "us/montana/",
      "us//montana",
      "us/Montana",
      "us montana",
      "https://download.geofabrik.de/north-america/us/montana",
    ]) {
      await assert.rejects(() => downloadRegion(bad, dir, 7), /--region/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("formatPresets lists all presets and their regions", () => {
  const text = formatPresets();
  for (const [name, regions] of Object.entries(PRESETS)) {
    assert.ok(text.includes(name), `missing preset ${name}`);
    for (const region of regions) {
      assert.ok(text.includes(region), `missing region ${region} under ${name}`);
    }
  }
});

test("CLI --list-presets prints presets and exits cleanly", () => {
  const out = execFileSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "src/osm-extract.ts", "--list-presets"],
    { cwd: PREP_DIR, encoding: "utf8" },
  );
  assert.match(out, /tour-divide/);
  assert.match(out, /western-us/);
  assert.match(out, /pacific-coast/);
  assert.match(out, /southwest/);
  assert.match(out, /colorado-trail/);
  assert.match(out, /us\/california/);
  assert.match(out, /us\/colorado/);
});
