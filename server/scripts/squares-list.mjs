// For the Karoo, whose downloads are capped at 100 KB (PLAN §5c). Run by tiles-upload.bat.
// - .tiles/v2/squares.txt: when the tiles were built, then the squares that have stops
//   ("162_-421" or, when split, "162_-421*2"). Squares not listed have nothing to download.
// - .tiles/v2/parts/<square>.<n>.json: squares over PART_BYTES cut into pieces
//   (n = 1, 2, …), each a list of the same records. The website keeps using the whole files.
// Does nothing when squares.txt is newer than index.json and the pieces exist.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";

const PART_BYTES = 80_000;
const primaryDir = new URL("../.tiles/v2/", import.meta.url);
const legacyDir = new URL("../public/tiles/v2/", import.meta.url);
const dir = existsSync(new URL("index.json", primaryDir)) || !existsSync(new URL("index.json", legacyDir)) ? primaryDir : legacyDir;
const index = new URL("index.json", dir), out = new URL("squares.txt", dir), partsDir = new URL("parts/", dir);
if (!existsSync(index)) process.exit(0);
if (existsSync(out) && existsSync(partsDir) && statSync(out).mtimeMs >= statSync(index).mtimeMs) process.exit(0);

const ix = JSON.parse(readFileSync(index, "utf8"));
rmSync(partsDir, { recursive: true, force: true });
mkdirSync(partsDir);
const listed = [];
let split = 0;
for (const cell of Object.keys(ix.cells).filter((c) => ix.cells[c] > 0)) {
  const text = readFileSync(new URL(`${cell}.json`, dir), "utf8");
  if (Buffer.byteLength(text) <= PART_BYTES) { listed.push(cell); continue; }
  const parts = [];
  let cur = [], size = 2;
  for (const rec of JSON.parse(text)) {
    const n = Buffer.byteLength(JSON.stringify(rec)) + 1;
    if (cur.length && size + n > PART_BYTES) { parts.push(cur); cur = []; size = 2; }
    cur.push(rec); size += n;
  }
  if (cur.length) parts.push(cur);
  parts.forEach((p, i) => writeFileSync(new URL(`${cell}.${i + 1}.json`, partsDir), JSON.stringify(p)));
  listed.push(`${cell}*${parts.length}`);
  split++;
}
writeFileSync(out, `${ix.builtAt}\n${listed.join(",")}\n`);
console.log(`squares.txt: ${listed.length} squares with stops, ${split} split into pieces`);
