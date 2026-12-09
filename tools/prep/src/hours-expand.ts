// Expand each POI's OSM `opening_hours` into UTC open / unknown spans for a
// race date window, so the Karoo never parses opening_hours (Decisions log,
// 2026-12-08). Spans are half-open [start, end) in UTC epoch minutes.
//
// opening_hours.js evaluates in the process's local time zone (it uses
// Date#getHours/getDay), so POIs are grouped by `tz` and evaluated with
// process.env.TZ set to that zone. Node applies a runtime TZ change
// immediately; the original value is restored afterwards.

import type { Poi } from "./schema.ts";

export type Span = [number, number];

/** Half-open UTC epoch-minute window [start, end). */
export interface HoursWindow {
  start: number;
  end: number;
}

/** Minimal view of an opening_hours.js instance. */
interface OpeningHoursLike {
  getOpenIntervals(from: Date, to: Date): Array<[Date, Date, boolean, string | undefined]>;
}
export type OpeningHoursCtor = new (value: string, nominatim?: object | null, optional?: object) => OpeningHoursLike;

export interface ExpandReport {
  expanded: number;
  noHours: number;
  failed: Array<{ id: string; name: string; hours: string; error: string }>;
}

const MS_PER_MIN = 60_000;
const DAY_MIN = 1440;

/**
 * Window for a race: from 00:00 UTC on the start date (the previous evening
 * anywhere in the Americas) to 12:00 UTC the day after the last race day, so
 * the whole local last day is covered in every US/Canadian zone.
 */
export function raceWindow(startDate: string, days: number): HoursWindow {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate);
  if (!m) throw new Error(`--race-start: expected YYYY-MM-DD, got ${JSON.stringify(startDate)}`);
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (new Date(ms).toISOString().slice(0, 10) !== startDate) throw new Error(`--race-start: not a real date: ${startDate}`);
  if (!Number.isInteger(days) || days < 1 || days > 120) throw new Error("--race-days must be an integer from 1 to 120");
  const start = ms / MS_PER_MIN;
  return { start, end: start + days * DAY_MIN + 12 * 60 };
}

// Country for public-holiday (PH) rules, from the POI's IANA zone. Only the
// countries a North American route can touch. Unknown → no country, so a PH
// rule fails to evaluate and the POI becomes Unknown rather than wrong.
const CA_ZONES = new Set([
  "America/Vancouver", "America/Edmonton", "America/Calgary", "America/Regina", "America/Swift_Current",
  "America/Winnipeg", "America/Toronto", "America/Montreal", "America/Halifax", "America/St_Johns",
  "America/Whitehorse", "America/Dawson", "America/Dawson_Creek", "America/Fort_Nelson", "America/Creston",
  "America/Moncton", "America/Glace_Bay", "America/Goose_Bay", "America/Iqaluit", "America/Rankin_Inlet",
  "America/Resolute", "America/Cambridge_Bay", "America/Inuvik", "America/Yellowknife", "America/Atikokan",
  "America/Blanc-Sablon", "America/Nipigon", "America/Thunder_Bay", "America/Rainy_River", "America/Pangnirtung",
]);
const MX_PREFIXES = [
  "America/Mexico_City", "America/Monterrey", "America/Merida", "America/Cancun", "America/Chihuahua",
  "America/Ciudad_Juarez", "America/Ojinaga", "America/Hermosillo", "America/Mazatlan", "America/Tijuana",
  "America/Matamoros", "America/Bahia_Banderas",
];
const US_ZONES = new Set([
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles",
  "America/Anchorage", "America/Juneau", "America/Sitka", "America/Metlakatla", "America/Yakutat", "America/Nome",
  "America/Adak", "America/Boise", "America/Detroit", "America/Menominee", "Pacific/Honolulu",
]);

export function countryForTz(tz: string): "us" | "ca" | "mx" | null {
  if (US_ZONES.has(tz) || /^America\/(Indiana|Kentucky|North_Dakota)\//.test(tz)) return "us";
  if (CA_ZONES.has(tz)) return "ca";
  if (MX_PREFIXES.includes(tz)) return "mx";
  return null;
}

/** Merge sorted-or-not spans; touching/overlapping spans become one. */
export function mergeSpans(spans: Span[]): Span[] {
  const sorted = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Span[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * Expand one opening_hours value. Must be called with process.env.TZ already
 * set to the POI's zone. Open spans are rounded inwards to whole minutes and
 * unknown spans outwards, so rounding never claims "open" when it isn't.
 */
export function expandOne(
  OH: OpeningHoursCtor,
  hours: string,
  where: { lat: number; lon: number; country: string | null },
  window: HoursWindow,
): { open: Span[]; openUnknown: Span[] } {
  // Coordinates must be strings: opening_hours.js silently ignores numbers
  // and falls back to 06:00/18:00 for sunrise/sunset.
  const nominatim = {
    lat: String(where.lat),
    lon: String(where.lon),
    address: where.country ? { country_code: where.country } : {},
  };
  const oh = new OH(hours, nominatim, { mode: 0 });
  const from = new Date(window.start * MS_PER_MIN);
  const to = new Date(window.end * MS_PER_MIN);
  const open: Span[] = [];
  const openUnknown: Span[] = [];
  for (const [a, b, unknown] of oh.getOpenIntervals(from, to)) {
    const s = a.getTime() / MS_PER_MIN;
    const e = b.getTime() / MS_PER_MIN;
    if (unknown) openUnknown.push([Math.floor(s), Math.ceil(e)]);
    else open.push([Math.ceil(s), Math.floor(e)]);
  }
  return { open: mergeSpans(open), openUnknown: mergeSpans(openUnknown) };
}

/**
 * Fill `open` / `openUnknown` on every POI (null when there are no hours or
 * they can't be evaluated — the Karoo shows Unknown). Mutates `pois`.
 */
export function expandAll(OH: OpeningHoursCtor, pois: Poi[], window: HoursWindow): ExpandReport {
  const report: ExpandReport = { expanded: 0, noHours: 0, failed: [] };
  const byTz = new Map<string, Poi[]>();
  for (const p of pois) {
    p.open = null;
    p.openUnknown = null;
    if (!p.hours) {
      report.noHours++;
      continue;
    }
    const list = byTz.get(p.tz) ?? [];
    list.push(p);
    byTz.set(p.tz, list);
  }
  const hadTz = Object.prototype.hasOwnProperty.call(process.env, "TZ");
  const savedTz = process.env.TZ;
  try {
    for (const [tz, group] of byTz) {
      process.env.TZ = tz;
      const country = countryForTz(tz);
      for (const p of group) {
        try {
          const r = expandOne(OH, p.hours!, { lat: p.lat, lon: p.lon, country }, window);
          p.open = r.open;
          p.openUnknown = r.openUnknown;
          report.expanded++;
        } catch (e) {
          const msg = String((e as Error)?.message ?? e).split("\n")[0];
          report.failed.push({ id: p.id, name: p.name, hours: p.hours!, error: msg });
        }
      }
    }
  } finally {
    if (hadTz) process.env.TZ = savedTz;
    else delete process.env.TZ;
  }
  return report;
}

/** Pretty JSON, but with number pairs kept on one line (intervals stay compact). */
export function stringifyRouteData(data: unknown): string {
  return JSON.stringify(data, null, 2).replace(/\[\s*(-?\d+),\s*(-?\d+)\s*\]/g, "[$1, $2]") + "\n";
}

// ---------------------------------------------------------------------------
// Zone-free expansion (for Cloudflare Workers and browsers, where the process
// time zone is fixed). opening_hours.js reads Date#getHours etc., so we run it
// with the process in UTC and feed it "wall-clock" dates: UTC fields set to
// the POI's local time. Each boundary it returns is converted back to real UTC
// with the zone's offset at that wall time.
//
// Sun-relative rules (sunrise, sunset, dawn, dusk) need real instants and are
// returned as unknown here; the Node path (expandAll) evaluates them properly.

const SUN_RE = /\b(sunrise|sunset|dawn|dusk)\b/i;

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/** Offset of `tz` from UTC in minutes at the real instant `utcMs` (e.g. -360 for MDT). */
export function zoneOffsetMin(tz: string, utcMs: number): number {
  let f = offsetFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    offsetFormatters.set(tz, f);
  }
  const parts: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(utcMs))) if (p.type !== "literal") parts[p.type] = Number(p.value);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / MS_PER_MIN);
}

/** Real UTC ms for a local wall time in `tz` (given as ms with UTC fields = wall fields). */
export function wallToUtcMs(tz: string, wallMs: number): number {
  // Two passes settle DST: guess with the offset at the wall time read as UTC, then re-check.
  let utc = wallMs - zoneOffsetMin(tz, wallMs) * MS_PER_MIN;
  utc = wallMs - zoneOffsetMin(tz, utc) * MS_PER_MIN;
  return utc;
}

/**
 * Same result as {@link expandOne} with `process.env.TZ = tz`, but without
 * touching the process time zone. The runtime's own zone must be UTC
 * (Workers always are; tests set TZ=UTC).
 */
export function expandOneZoned(
  OH: OpeningHoursCtor,
  hours: string,
  where: { lat: number; lon: number; tz: string; country: string | null },
  window: HoursWindow,
): { open: Span[]; openUnknown: Span[] } {
  if (SUN_RE.test(hours)) return { open: [], openUnknown: [[window.start, window.end]] };
  const nominatim = {
    lat: String(where.lat),
    lon: String(where.lon),
    address: where.country ? { country_code: where.country } : {},
  };
  const oh = new OH(hours, nominatim, { mode: 0 });
  // Wall-clock window, padded a day each side so the clip below is exact.
  const fromWall = window.start * MS_PER_MIN + zoneOffsetMin(where.tz, window.start * MS_PER_MIN) * MS_PER_MIN - DAY_MIN * MS_PER_MIN;
  const toWall = window.end * MS_PER_MIN + zoneOffsetMin(where.tz, window.end * MS_PER_MIN) * MS_PER_MIN + DAY_MIN * MS_PER_MIN;
  const open: Span[] = [];
  const openUnknown: Span[] = [];
  for (const [a, b, unknown] of oh.getOpenIntervals(new Date(fromWall), new Date(toWall))) {
    const s = Math.max(wallToUtcMs(where.tz, a.getTime()) / MS_PER_MIN, window.start);
    const e = Math.min(wallToUtcMs(where.tz, b.getTime()) / MS_PER_MIN, window.end);
    if (e <= s) continue;
    if (unknown) openUnknown.push([Math.floor(s), Math.ceil(e)]);
    else open.push([Math.ceil(s), Math.floor(e)]);
  }
  return { open: mergeSpans(open), openUnknown: mergeSpans(openUnknown) };
}
