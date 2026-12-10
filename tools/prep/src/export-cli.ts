// Validate a route data JSON and write the files that go to the Karoo.
//
//   node --experimental-strip-types --no-warnings src/export-cli.ts out/tour-divide-2027.json
//        [--publish-dir out/site] [--stage-dir out/device] [--pretty] [--check]
//
// --publish-dir (rider path, docs/route-delivery.md "Hosting"): writes
//   <dir>/<routeId>/<routeId>.v<N>.json, <dir>/<routeId>/latest.json and
//   <dir>/_headers; upload <dir> as-is to the static host. Refuses to overwrite
//   an already published version with different contents.
// Without --publish-dir (developer adb path, used by scripts/sideload.*):
//   writes <stage-dir>/<routeId>.v<N>.json and prints its path as the last line.
// Files are compact JSON unless --pretty. --check validates and prints the
// file name without writing. Exit codes: 0 ok, 1 invalid data or I/O error, 2 usage.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { RouteData } from "./schema.ts";
import { buildLatestManifest, pagesHeaders, prepareExport, publishPaths } from "./export.ts";

const USAGE = `Usage: export-cli.ts <route.json> [--publish-dir out/site] [--stage-dir out/device] [--pretty] [--check]\n`;

const kb = (n: number) => `${(n / 1024).toFixed(1)} KiB`;

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "publish-dir": { type: "string" },
      "stage-dir": { type: "string", default: join("out", "device") },
      pretty: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help || positionals.length !== 1) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 2);
  }

  let data: unknown;
  try {
    data = JSON.parse(await readFile(positionals[0], "utf8"));
  } catch (e) {
    throw new Error(`${positionals[0]}: ${(e as Error).message}`);
  }
  const exp = prepareExport(data, { compact: !values.pretty });
  const rd = data as RouteData;
  for (const w of exp.warnings) console.error(`warning: ${w}`);
  console.error(`OK: ${rd.pois.length} POIs, ${kb(exp.bytes)} (${kb(exp.gzipBytes)} gzipped)`);

  if (values.check) {
    console.log(exp.fileName);
    return;
  }

  const pub = values["publish-dir"];
  if (pub !== undefined) {
    const paths = publishPaths(rd.routeId, exp.fileName);
    const filePath = join(pub, paths.file);
    const existing = await readIfExists(filePath);
    if (existing !== null && existing !== exp.text)
      throw new Error(`${filePath} is already published with different contents; bump the version instead of reusing it`);
    await mkdir(join(pub, rd.routeId), { recursive: true });
    await writeFile(filePath, exp.text);
    const manifestPath = join(pub, paths.manifest);
    await writeFile(manifestPath, JSON.stringify(buildLatestManifest(rd, exp), null, 2) + "\n");
    await writeFile(join(pub, "_headers"), pagesHeaders());
    console.error(`Published ${filePath} and ${manifestPath}; upload ${pub} to the static host`);
    console.log(manifestPath);
    return;
  }

  const dir = values["stage-dir"];
  await mkdir(dir, { recursive: true });
  const path = join(dir, exp.fileName);
  await writeFile(path, exp.text);
  console.log(path);
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
