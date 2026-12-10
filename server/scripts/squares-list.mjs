// Writes public/tiles/v2/squares.txt from index.json if it's missing or older (tiles built before
// the tile tool wrote it). The Karoo reads it to skip squares with no stops.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
const dir = new URL("../public/tiles/v2/", import.meta.url);
const index = new URL("index.json", dir), out = new URL("squares.txt", dir);
if (!existsSync(index)) process.exit(0);
if (existsSync(out) && statSync(out).mtimeMs >= statSync(index).mtimeMs) process.exit(0);
const ix = JSON.parse(readFileSync(index, "utf8"));
const cells = Object.keys(ix.cells).filter((c) => ix.cells[c] > 0);
writeFileSync(out, `${ix.builtAt}\n${cells.join(",")}\n`);
console.log(`squares.txt: ${cells.length} squares with stops`);
