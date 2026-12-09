// Validate a route data JSON and stage the copy that goes onto the Karoo.
//
//   node --experimental-strip-types --no-warnings src/export-cli.ts out/tour-divide-2027.json
//        [--stage-dir out/device] [--pretty] [--check]
//
// Writes <stage-dir>/<routeId>.v<version>.json (compact unless --pretty) and
// prints its path as the last line of stdout; the sideload scripts read it.
// --check validates and prints the device file name without writing.
// Exit codes: 0 ok, 1 invalid data or I/O error, 2 usage.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { prepareExport } from "./export.ts";

const USAGE = `Usage: export-cli.ts <route.json> [--stage-dir out/device] [--pretty] [--check]\n`;

const kb = (n: number) => `${(n / 1024).toFixed(1)} KiB`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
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
  for (const w of exp.warnings) console.error(`warning: ${w}`);
  const pois = (data as { pois: unknown[] }).pois.length;
  console.error(`OK: ${pois} POIs, ${kb(exp.bytes)} (${kb(exp.gzipBytes)} gzipped)`);

  if (values.check) {
    console.log(exp.fileName);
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
