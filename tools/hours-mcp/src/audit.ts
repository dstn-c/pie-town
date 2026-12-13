import { readFileSync } from "node:fs";
import { checkHours } from "./opening-hours.ts";
import {
  exportBatchSql,
  type AdminBatchPayload,
  type SampledSuggestion,
  type StopCategory,
} from "./sampler.ts";

export type AnomalyCode =
  | "no_concrete_hours"
  | "single_day_schedule"
  | "short_window_happy_hour"
  | "evening_only_inversion"
  | "lodging_dining_hours";

export interface HoursAnomaly {
  code: AnomalyCode;
  message: string;
}

export interface GpxWaypointHours {
  slugId: string;
  name: string;
  category: StopCategory;
  lat: number;
  lon: number;
  phone: string | null;
  hours: string | null;
  rawDesc: string;
}

export interface AuditedStop {
  stopId: string;
  name: string;
  category: string | null;
  proposedHours: string | null;
  website: string | null;
  phone: string | null;
  needsHumanCallCheck: boolean;
  anomalies: HoursAnomaly[];
  gpxMatch: {
    wptName: string;
    gpxHours: string | null;
    rawDesc: string;
    distM: number;
    status: "agreed" | "conflict" | "gpx_unparsed";
  } | null;
  verdict: "verified" | "needs_review";
  item: SampledSuggestion;
}

export interface AuditSummary {
  total: number;
  verifiedCount: number;
  needsReviewCount: number;
  anomalyCount: number;
  gpxAgreedCount: number;
  gpxConflictCount: number;
  humanCallCheckCount: number;
  gpxWaypointsWithParsedHours: number;
}

export interface AuditReport {
  generatedAt: string;
  summary: AuditSummary;
  verified: AuditedStop[];
  needsReview: AuditedStop[];
  cleanSql: string;
}

const DAY_ORDER = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
type OsmDay = (typeof DAY_ORDER)[number];

interface ParsedRuleSpan {
  days: Set<OsmDay>;
  startMin: number;
  endMin: number;
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function expandDaySpec(spec: string): Set<OsmDay> {
  const out = new Set<OsmDay>();
  for (const part of spec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const range = /^(Mo|Tu|We|Th|Fr|Sa|Su)-(Mo|Tu|We|Th|Fr|Sa|Su)$/.exec(trimmed);
    if (range) {
      const a = DAY_ORDER.indexOf(range[1] as OsmDay);
      const b = DAY_ORDER.indexOf(range[2] as OsmDay);
      if (a <= b) {
        for (let i = a; i <= b; i++) out.add(DAY_ORDER[i]);
      } else {
        for (let i = a; i < DAY_ORDER.length; i++) out.add(DAY_ORDER[i]);
        for (let i = 0; i <= b; i++) out.add(DAY_ORDER[i]);
      }
    } else if ((DAY_ORDER as readonly string[]).includes(trimmed)) {
      out.add(trimmed as OsmDay);
    }
  }
  return out;
}

function parseOsmRuleSpans(hours: string): ParsedRuleSpan[] {
  if (hours.trim() === "24/7") {
    return [{ days: new Set(DAY_ORDER), startMin: 0, endMin: 1440 }];
  }
  const spans: ParsedRuleSpan[] = [];
  for (const rule of hours.split(";")) {
    const trimmed = rule.trim();
    if (!trimmed) continue;
    const m = /^([A-Za-z,-]+)\s+(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(trimmed);
    if (!m) continue;
    const days = expandDaySpec(m[1]);
    if (days.size === 0) continue;
    spans.push({
      days,
      startMin: parseMinutes(m[2]),
      endMin: parseMinutes(m[3]),
    });
  }
  return spans;
}

/**
 * Flags common scraping glitches on normalized OSM `opening_hours` strings:
 * - 1-day-only schedule (incomplete JSON-LD)
 * - <= 3 hour daily windows (likely Happy Hour)
 * - Sudden late-evening opening (>= 19:00) alongside daytime weekday hours (AM/PM flip)
 * - Short dining hours attached to a lodging stop
 */
export function detectHoursAnomalies(opts: {
  stopId: string;
  hours: string | null | undefined;
  category?: string | null;
}): HoursAnomaly[] {
  const hours = opts.hours?.trim();
  if (!hours || hours === "24/7") return [];

  const spans = parseOsmRuleSpans(hours);
  if (spans.length === 0) {
    // Allow valid seasonal schedules like "May-Oct Mo-Su 11:00-16:00", but reject comment-only prose.
    if (!/\d{1,2}:\d{2}/.test(hours) || /"/.test(hours) || /&[#a-z0-9]+;/i.test(hours)) {
      return [
        {
          code: "no_concrete_hours",
          message: `No concrete opening time schedule (${hours.slice(0, 80)}); likely quoted review or comment-only text`,
        },
      ];
    }
    return [];
  }

  const anomalies: HoursAnomaly[] = [];
  const coveredDays = new Set<OsmDay>();
  const durations: number[] = [];
  let minStart = Infinity;
  let maxStart = -1;
  let maxEnd = -1;

  for (const s of spans) {
    for (const d of s.days) coveredDays.add(d);
    const dur = s.endMin > s.startMin ? s.endMin - s.startMin : (1440 - s.startMin) + s.endMin;
    durations.push(dur);
    if (s.startMin < minStart) minStart = s.startMin;
    if (s.startMin > maxStart) maxStart = s.startMin;
    if (s.endMin > maxEnd) maxEnd = s.endMin;
  }

  if (coveredDays.size === 1) {
    anomalies.push({
      code: "single_day_schedule",
      message: `Only 1 day of week covered (${[...coveredDays].join(",")}); likely incomplete JSON-LD`,
    });
  }

  if (durations.length > 0 && durations.every((d) => d > 0 && d <= 180)) {
    anomalies.push({
      code: "short_window_happy_hour",
      message: `All open windows are <= 3 hours (${hours}); likely Happy Hour or partial shift`,
    });
  }

  // E.g. Mo-Th,Su 08:00-23:00; Fr,Sa 20:00-24:00 (08:00 AM misread as 20:00 PM)
  if (minStart <= 12 * 60 && maxStart >= 19 * 60 && maxStart - minStart >= 8 * 60) {
    anomalies.push({
      code: "evening_only_inversion",
      message: `Large opening-time jump (${Math.floor(minStart / 60)}:00 vs ${Math.floor(maxStart / 60)}:00); possible AM/PM inversion`,
    });
  }

  const isLodging = opts.category === "lodging" || opts.stopId.endsWith("#lodging");
  if (isLodging && minStart >= 10 * 60 && maxEnd <= 22 * 60) {
    anomalies.push({
      code: "lodging_dining_hours",
      message: `Lodging stop has daytime/evening dining hours (${hours}); verify front-desk vs restaurant`,
    });
  }

  return anomalies;
}

const GPX_KINDS: Record<string, StopCategory> = {
  water: "water",
  food: "food",
  coffee: "food",
  bar: "food",
  store: "food",
  convenience_store: "food",
  grocery: "food",
  gas: "food",
  shelter: "lodging",
  lodging: "lodging",
  bike_shop: "bike",
};

const PHONE_RE = /(?<![\d+])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/;

function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function xmlTag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`).exec(block);
  return m ? decodeXml(m[1]) : null;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function parseLooseTimePair(rawStart: string, rawEnd: string): string | null {
  const parsePart = (tok: string): { h: number; m: number; meridiem: "am" | "pm" | null } | null => {
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(tok.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    const mer = m[3] ? (m[3].toLowerCase() as "am" | "pm") : null;
    if (h > 24 || min > 59) return null;
    return { h, m: min, meridiem: mer };
  };

  const s = parsePart(rawStart);
  const e = parsePart(rawEnd);
  if (!s || !e) return null;

  let sh = s.h;
  let eh = e.h;

  if (s.meridiem === "pm" && sh < 12) sh += 12;
  if (s.meridiem === "am" && sh === 12) sh = 0;
  if (e.meridiem === "pm" && eh < 12) eh += 12;
  if (e.meridiem === "am" && eh === 12) eh = 0;

  // Shorthand without am/pm like "7-2" or "5:30 - 7": if end <= start (or tiny morning span like 5:30-7), end is PM.
  if (!s.meridiem && !e.meridiem) {
    if (eh >= 1 && eh <= 11 && (eh <= sh || (sh <= 9 && eh - sh <= 3))) eh += 12;
  } else if (!s.meridiem && e.meridiem === "pm") {
    // e.g. "9-7pm" -> 09:00-19:00, "11-9pm" -> 11:00-21:00
    if (sh > eh && sh <= 12) sh = sh === 12 ? 12 : sh;
  }

  if (eh === 0 && sh > 0) eh = 24;
  if (sh < 0 || sh > 23 || eh < 0 || eh > 24) return null;
  return `${String(sh).padStart(2, "0")}:${String(s.m).padStart(2, "0")}-${String(eh).padStart(2, "0")}:${String(e.m).padStart(2, "0")}`;
}

const GPX_DAY_MAP: Record<string, OsmDay> = {
  m: "Mo", mo: "Mo", mon: "Mo", monday: "Mo",
  tu: "Tu", tue: "Tu", tues: "Tu", tuesday: "Tu",
  w: "We", we: "We", wed: "We", weds: "We", wednesday: "We",
  th: "Th", thu: "Th", thur: "Th", thurs: "Th", thursday: "Th",
  f: "Fr", fr: "Fr", fri: "Fr", friday: "Fr",
  sa: "Sa", sat: "Sa", saturday: "Sa",
  su: "Su", sun: "Su", sunday: "Su",
};

function expandGpxDays(raw: string): OsmDay[] | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^open\s+/i, "")
    .replace(/\b(?:daily|dailyl|everyday|every\s+day|7\s*days)\b/gi, "mo-su")
    .replace(/\bm\s*-\s*s\b/gi, "mo-sa")
    .replace(/\bm\s*-\s*f\b/gi, "mo-fr")
    .replace(/\s*(?:&|and)\s*/gi, ",");

  const set = new Set<OsmDay>();
  for (const part of cleaned.split(",")) {
    const p = part.trim();
    if (!p) continue;
    const range = /^([a-z]+)\s*(?:-|–|to|thru)\s*([a-z]+)$/.exec(p);
    if (range) {
      const a = GPX_DAY_MAP[range[1]];
      const b = GPX_DAY_MAP[range[2]];
      if (!a || !b) return null;
      const ai = DAY_ORDER.indexOf(a);
      const bi = DAY_ORDER.indexOf(b);
      if (ai <= bi) {
        for (let i = ai; i <= bi; i++) set.add(DAY_ORDER[i]);
      } else {
        for (let i = ai; i < DAY_ORDER.length; i++) set.add(DAY_ORDER[i]);
        for (let i = 0; i <= bi; i++) set.add(DAY_ORDER[i]);
      }
    } else {
      const d = GPX_DAY_MAP[p];
      if (!d) return null;
      set.add(d);
    }
  }
  return set.size > 0 ? DAY_ORDER.filter((d) => set.has(d)) : null;
}

function formatDayGroup(days: OsmDay[]): string {
  const idxs = days.map((d) => DAY_ORDER.indexOf(d)).sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < idxs.length) {
    let j = i;
    while (j + 1 < idxs.length && idxs[j + 1] === idxs[j] + 1) j++;
    const len = j - i + 1;
    if (len >= 3) parts.push(`${DAY_ORDER[idxs[i]]}-${DAY_ORDER[idxs[j]]}`);
    else if (len === 2) parts.push(`${DAY_ORDER[idxs[i]]},${DAY_ORDER[idxs[j]]}`);
    else parts.push(DAY_ORDER[idxs[i]]);
    i = j + 1;
  }
  return parts.join(",");
}

/**
 * Parses human-written GPX `<desc>` hours strings (e.g. "Open daily: 7am-7pm",
 * "Open Wed-Mon 9am-5pm", "Open 24hrs", "Sunday & Monday: 7-2") into strict OSM `opening_hours`.
 */
export function parseGpxDescHours(desc: string, where?: { lat: number; lon: number; tz: string }): string | null {
  const lines = desc
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(?:ph|phone|tel|hours?)[:\s]*$/i.test(l) && !/^(?:ph|phone|tel)\b/i.test(l));

  if (lines.some((l) => /\b(?:open\s*)?24\s*(?:hrs?|hours?|\/7)\b/i.test(l))) {
    return "24/7";
  }

  const dayMap = new Map<OsmDay, string>();
  const closedDays = new Set<OsmDay>();

  for (const line of lines) {
    if (/\bkitchen\s+closes\b/i.test(line)) continue;
    const cleaned = line.replace(/^open\s+/i, "").trim();

    // Case 1: "<days>[: ] <start>-<end>" or "<days>[: ] closed"
    const m = /^([a-z,\s&\-–]+?)(?::|\s)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i.exec(cleaned);
    if (m) {
      const days = expandGpxDays(m[1]);
      const span = parseLooseTimePair(m[2], m[3]);
      if (days && span) {
        for (const d of days) dayMap.set(d, span);
        continue;
      }
    }

    const closedMatch = /^([a-z,\s&\-–]+?)(?::|\s)\s*closed\b/i.exec(cleaned);
    if (closedMatch) {
      const days = expandGpxDays(closedMatch[1]);
      if (days) {
        for (const d of days) closedDays.add(d);
        continue;
      }
    }

    // Case 2: bare time range with no days (assume Mo-Su unless overridden by another line)
    const bare = /^(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/i.exec(cleaned);
    if (bare) {
      const span = parseLooseTimePair(bare[1], bare[2]);
      if (span) {
        for (const d of DAY_ORDER) {
          if (!dayMap.has(d)) dayMap.set(d, span);
        }
      }
    }
  }

  for (const d of closedDays) dayMap.delete(d);
  if (dayMap.size === 0) return null;

  const bySpan = new Map<string, OsmDay[]>();
  for (const d of DAY_ORDER) {
    const span = dayMap.get(d);
    if (!span) continue;
    const list = bySpan.get(span) ?? [];
    list.push(d);
    bySpan.set(span, list);
  }

  const candidate = [...bySpan.entries()]
    .map(([span, days]) => `${formatDayGroup(days)} ${span}`)
    .join("; ");

  const checked = checkHours(candidate, where);
  return checked.error === null ? (checked.normalized ?? candidate) : null;
}

export function parseGpxWaypointsWithHours(gpxPath: string): GpxWaypointHours[] {
  const xml = readFileSync(gpxPath, "utf8");
  const wptRe = /<wpt\s+lat="([^"]+)"\s+lon="([^"]+)">([\s\S]*?)<\/wpt>/g;
  const out: GpxWaypointHours[] = [];

  for (const m of xml.matchAll(wptRe)) {
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    const body = m[3];
    const name = xmlTag(body, "name");
    const cmt = xmlTag(body, "cmt")?.toLowerCase() ?? "";
    const type = xmlTag(body, "type")?.toLowerCase() ?? "";
    const desc = xmlTag(body, "desc");
    const category = GPX_KINDS[cmt] ?? GPX_KINDS[type];
    if (!category || !name || !desc) continue;

    const phoneMatch = PHONE_RE.exec(desc);
    const phone = phoneMatch ? phoneMatch[0].trim() : null;
    const hours = parseGpxDescHours(desc, { lat, lon, tz: "America/Denver" });
    out.push({
      slugId: `gpx:${slugify(name)}`,
      name,
      category,
      lat,
      lon,
      phone,
      hours,
      rawDesc: desc,
    });
  }
  return out;
}

function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function nameTokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((t) => t.length >= 3 && !["the", "and", "bar", "grill", "cafe", "store"].includes(t)),
  );
}

function namesOverlap(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.size === 0 || tb.size === 0) return a.toLowerCase().trim() === b.toLowerCase().trim();
  for (const t of ta) {
    if (tb.has(t)) return true;
  }
  return false;
}

function findGpxMatch(
  item: SampledSuggestion,
  gpxWaypoints: GpxWaypointHours[],
): { wpt: GpxWaypointHours; distM: number } | null {
  const exact = gpxWaypoints.find((w) => w.slugId === item.stopId);
  if (exact) return { wpt: exact, distM: 0 };

  const meta = item.stopMeta;
  if (!meta) return null;

  let best: { wpt: GpxWaypointHours; distM: number } | null = null;
  for (const w of gpxWaypoints) {
    if (w.category !== meta.category) continue;
    const d = haversineM(meta.lat, meta.lon, w.lat, w.lon);
    if (d <= 200 && namesOverlap(meta.name, w.name)) {
      if (!best || d < best.distM) best = { wpt: w, distM: Math.round(d) };
    }
  }
  return best;
}

export function auditHoursBatch(
  batchPayload: AdminBatchPayload,
  opts: { gpxPath?: string; now?: string } = {},
): AuditReport {
  const allItems = [...batchPayload.pending, ...batchPayload.auto];
  const gpxWaypoints = opts.gpxPath ? parseGpxWaypointsWithHours(opts.gpxPath) : [];

  const verified: AuditedStop[] = [];
  const needsReview: AuditedStop[] = [];
  let anomalyCount = 0;
  let gpxAgreedCount = 0;
  let gpxConflictCount = 0;

  for (const item of allItems) {
    const proposedHours = item.fields.hours ?? null;
    const category = item.stopMeta?.category ?? null;
    const name = item.stopMeta?.name ?? item.stopId;

    const anomalies = detectHoursAnomalies({
      stopId: item.stopId,
      hours: proposedHours,
      category,
    });
    if (anomalies.length > 0) anomalyCount++;

    let gpxMatch: AuditedStop["gpxMatch"] = null;
    const matched = findGpxMatch(item, gpxWaypoints);
    if (matched) {
      let status: "agreed" | "conflict" | "gpx_unparsed" = "gpx_unparsed";
      if (matched.wpt.hours && proposedHours) {
        if (matched.wpt.hours === proposedHours) {
          status = "agreed";
          gpxAgreedCount++;
        } else {
          status = "conflict";
          gpxConflictCount++;
        }
      }
      gpxMatch = {
        wptName: matched.wpt.name,
        gpxHours: matched.wpt.hours,
        rawDesc: matched.wpt.rawDesc,
        distM: matched.distM,
        status,
      };
    }

    const flagged =
      anomalies.length > 0 ||
      gpxMatch?.status === "conflict" ||
      item.needsHumanCallCheck ||
      item.riskTier === "high";

    const audited: AuditedStop = {
      stopId: item.stopId,
      name,
      category,
      proposedHours,
      website: item.website,
      phone: item.phone,
      needsHumanCallCheck: item.needsHumanCallCheck,
      anomalies,
      gpxMatch,
      verdict: flagged ? "needs_review" : "verified",
      item,
    };

    if (flagged) needsReview.push(audited);
    else verified.push(audited);
  }

  // Clean SQL excludes items with structural anomalies (but still keeps 1-in-N spot checks unless anomalous).
  const sqlEligible = allItems.filter((item) => {
    const a = detectHoursAnomalies({
      stopId: item.stopId,
      hours: item.fields.hours ?? null,
      category: item.stopMeta?.category ?? null,
    });
    return a.length === 0;
  });

  const summary: AuditSummary = {
    total: allItems.length,
    verifiedCount: verified.length,
    needsReviewCount: needsReview.length,
    anomalyCount,
    gpxAgreedCount,
    gpxConflictCount,
    humanCallCheckCount: allItems.filter((i) => i.needsHumanCallCheck).length,
    gpxWaypointsWithParsedHours: gpxWaypoints.filter((w) => w.hours !== null).length,
  };

  return {
    generatedAt: opts.now ?? new Date().toISOString(),
    summary,
    verified,
    needsReview,
    cleanSql: exportBatchSql(sqlEligible),
  };
}
