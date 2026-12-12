// Opening hours the Karoo can't read itself (PLAN §5c step 2): seasons, sunrise/sunset, open
// ends, comments… about 4% of the stop map. Run by tiles-upload.bat (Node, no Worker
// CPU limit). For every square with such stops, writes .tiles/v2/hours/<square>.json:
//   { "start": <UTC epoch minute>, "end": …, "stops": { "osm:node/1": [open, unknown], … } }
// where open/unknown are flat lists of minute gaps, each from the previous boundary (the first
// from start): [s1, e1 - s1, s2 - e1, e2 - s2, …]. Small numbers keep files under the Karoo's
// 100 KB download limit.
// Spans cover WINDOW_DAYS from today, so refresh tiles at least every few months to keep them current.
// squares.txt gets a third line listing the squares that have an hours file.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { expand } from "../src/hours.ts";

const WINDOW_DAYS = 120;
const primaryDir = new URL("../.tiles/v2/", import.meta.url);
const legacyDir = new URL("../public/tiles/v2/", import.meta.url);
const dir = existsSync(new URL("index.json", primaryDir)) || !existsSync(new URL("index.json", legacyDir)) ? primaryDir : legacyDir;
const hoursDir = new URL("hours/", dir);
const index = new URL("index.json", dir), list = new URL("squares.txt", dir);
if (!existsSync(index) || !existsSync(list)) process.exit(0);

// --- What the Karoo's SimpleHoursEvaluator reads (keep in step with it) ---
const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const SPAN = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/;
const ADDITIONAL = /(?<=\d|off|closed)\s*,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)\b)/;
function daysOk(token: string): boolean {
  return token.split(",").every((part) => {
    const ends = part.split("-");
    return (ends.length === 1 || ends.length === 2) && ends.every((d) => DAYS.includes(d));
  });
}
function timesOk(token: string): boolean {
  if (/^(off|closed)$/i.test(token) || token === "24/7") return true;
  return token.split(",").every((part) => {
    const m = SPAN.exec(part);
    if (!m) return false;
    const [sh, sm, eh, em] = m.slice(1).map(Number);
    if (sh > 23 || sm > 59 || eh > 48 || em > 59) return false;
    const s = sh * 60 + sm;
    let e = eh * 60 + em;
    if (e === s) return false;
    if (e < s) e += 1440;
    return e - s <= 1440;
  });
}
export function karooReads(hours: string): boolean {
  const text = hours.trim();
  if (!text) return false;
  let saw = false;
  for (const raw of text.split(";")) {
    for (const rawPart of raw.trim().split(ADDITIONAL)) {
      const rule = rawPart.trim().replace(/\s*,\s*/g, ",").replace(/\s*-\s*/g, "-");
      if (!rule) continue;
      let tokens = rule.split(/\s+/);
      if (tokens.length > 1 && tokens.at(-1) === "open") tokens = tokens.slice(0, -1);
      if (tokens.length === 1) { if (!timesOk(tokens[0])) return false; }
      else if (tokens.length === 2) {
        const named = tokens[0].split(",").filter((d) => d !== "PH");
        if (named.length === 0) continue;
        if (!daysOk(named.join(",")) || !timesOk(tokens[1])) return false;
      } else return false;
      saw = true;
    }
  }
  return saw;
}

// --- Build ---
const TYPES: Record<string, string> = { n: "node", w: "way", r: "relation" };
const start = Math.floor(Date.now() / 86_400_000) * 1440 - 1440; // yesterday 00:00 UTC
const window = { start, end: start + (WINDOW_DAYS + 1) * 1440 };
function flat(spans: Array<[number, number]>): number[] {
  const out: number[] = [];
  let prev = start;
  for (const [s, e] of spans) { out.push(s - prev, e - s); prev = e; }
  return out;
}

rmSync(hoursDir, { recursive: true, force: true });
mkdirSync(hoursDir);
const ix = JSON.parse(readFileSync(index, "utf8"));
const withHours: string[] = [];
let stops = 0, failed = 0, biggest = 0;
for (const cell of Object.keys(ix.cells).filter((c) => ix.cells[c] > 0)) {
  const out: Record<string, [number[], number[]]> = {};
  for (const [t, id, lat, lon, tags, , tz] of JSON.parse(readFileSync(new URL(`${cell}.json`, dir), "utf8"))) {
    const h = tags.opening_hours?.trim();
    if (!h || karooReads(h)) continue;
    try {
      const { open, openUnknown } = expand(h, { lat, lon, tz }, window);
      out[`osm:${TYPES[t]}/${id}`] = [flat(open), flat(openUnknown)];
      stops++;
    } catch {
      failed++; // opening_hours.js can't read it either: stays unknown on the Karoo
    }
  }
  if (Object.keys(out).length === 0) continue;
  const text = JSON.stringify({ start: window.start, end: window.end, stops: out });
  if (text.length > 90_000) { console.log(`hours: ${cell} too big for the Karoo (${text.length} bytes), skipped`); continue; }
  biggest = Math.max(biggest, text.length);
  writeFileSync(new URL(`${cell}.json`, hoursDir), text);
  withHours.push(cell);
}
const lines = readFileSync(list, "utf8").trim().split("\n").slice(0, 2);
writeFileSync(list, `${lines.join("\n")}\n${withHours.join(",")}\n`);
console.log(`hours: ${stops} stops in ${withHours.length} squares (${failed} unreadable), largest ${(biggest / 1024).toFixed(0)} KB, valid ${WINDOW_DAYS} days`);
