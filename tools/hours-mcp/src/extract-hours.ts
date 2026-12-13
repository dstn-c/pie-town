import { checkHours, type GeoLocation } from "./opening-hours.ts";

export type ExtractionSource = "json-ld" | "text";
export type Confidence = "high" | "medium" | "low";

export interface ExtractedCandidate {
  hours: string;
  sourceType: ExtractionSource;
  confidence: Confidence;
  raw: string;
  warnings: string[];
}

export interface RejectedCandidate {
  raw: string;
  candidate: string;
  sourceType: ExtractionSource;
  error: string;
  suggestion: string | null;
}

export interface ExtractionResult {
  best: ExtractedCandidate | null;
  candidates: ExtractedCandidate[];
  rejected: RejectedCandidate[];
}

export interface FetchWebsiteResult extends ExtractionResult {
  url: string;
  finalUrl: string;
  httpStatus: number;
  contentType: string | null;
  checkedSubpages?: string[];
}

const DAY_ORDER = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
type OsmDay = (typeof DAY_ORDER)[number];

const DAY_ALIASES: Record<string, OsmDay> = {
  mo: "Mo", mon: "Mo", monday: "Mo",
  tu: "Tu", tue: "Tu", tues: "Tu", tuesday: "Tu",
  we: "We", wed: "We", weds: "We", wednesday: "We",
  th: "Th", thu: "Th", thur: "Th", thurs: "Th", thursday: "Th",
  fr: "Fr", fri: "Fr", friday: "Fr",
  sa: "Sa", sat: "Sa", saturday: "Sa",
  su: "Su", sun: "Su", sunday: "Su",
};

const CONFIDENCE_RANK: Record<Confidence, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

function normalizeDayToken(raw: string): OsmDay | null {
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/schema\.org\//i, "")
    .replace(/^schema:/i, "")
    .replace(/[^a-z]/gi, "")
    .toLowerCase();
  return DAY_ALIASES[cleaned] ?? null;
}

function expandDayRange(start: OsmDay, end: OsmDay): OsmDay[] {
  const i0 = DAY_ORDER.indexOf(start);
  const i1 = DAY_ORDER.indexOf(end);
  if (i0 < 0 || i1 < 0) return [];
  const out: OsmDay[] = [];
  if (i0 <= i1) {
    for (let i = i0; i <= i1; i++) out.push(DAY_ORDER[i]);
  } else {
    for (let i = i0; i < DAY_ORDER.length; i++) out.push(DAY_ORDER[i]);
    for (let i = 0; i <= i1; i++) out.push(DAY_ORDER[i]);
  }
  return out;
}

function formatDayList(days: OsmDay[]): string {
  const unique = DAY_ORDER.filter((d) => days.includes(d));
  if (unique.length === 0) return "";
  if (unique.length === 7) return "Mo-Su";

  const runs: string[] = [];
  let i = 0;
  while (i < unique.length) {
    let j = i;
    while (
      j + 1 < unique.length &&
      DAY_ORDER.indexOf(unique[j + 1]) === DAY_ORDER.indexOf(unique[j]) + 1
    ) {
      j++;
    }
    const len = j - i + 1;
    if (len >= 3) {
      runs.push(`${unique[i]}-${unique[j]}`);
    } else if (len === 2) {
      runs.push(`${unique[i]},${unique[j]}`);
    } else {
      runs.push(unique[i]);
    }
    i = j + 1;
  }
  return runs.join(",");
}

/** Parses a single time token like "9am", "9:30 PM", "09:00:00", "24:00", "noon", "midnight". */
function parseTimeToken(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/\./g, "");
  if (s === "noon") return "12:00";
  if (s === "midnight") return "00:00";

  const m = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(s);
  if (!m) return null;

  let hour = Number(m[1]);
  const minute = m[2] !== undefined ? Number(m[2]) : 0;
  const ampm = m[3]?.replace(/\./g, "").toLowerCase();

  if (minute < 0 || minute > 59) return null;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    if (ampm === "am") {
      if (hour === 12) hour = 0;
    } else if (ampm === "pm") {
      if (hour !== 12) hour += 12;
    }
  } else {
    if (hour === 24 && minute === 0) return "24:00";
    if (hour < 0 || hour > 23) return null;
  }

  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseTimeRange(raw: string): string | null {
  const m = /^\s*([0-9:.]+\s*(?:am|pm|a\.m\.|p\.m\.)?|noon|midnight)\s*(?:-|–|—|to|until)\s*([0-9:.]+\s*(?:am|pm|a\.m\.|p\.m\.)?|noon|midnight)\s*$/i.exec(raw);
  if (!m) return null;
  const open = parseTimeToken(m[1]);
  let close = parseTimeToken(m[2]);
  if (!open || !close) return null;
  if (close === "00:00" && open !== "00:00") close = "24:00";
  return `${open}-${close}`;
}

function parseDayExpression(raw: string): OsmDay[] | null {
  const cleaned = raw
    .trim()
    .replace(/\b(daily|every\s*day|everyday|all\s*week|7\s*days(?:\s*a\s*week)?)\b/gi, "Mo-Su")
    .replace(/\bweekdays?\b/gi, "Mo-Fr")
    .replace(/\bweekends?\b/gi, "Sa-Su")
    .replace(/\s*(?:&|and)\s*/gi, ",");

  const parts = cleaned.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const out = new Set<OsmDay>();

  for (const part of parts) {
    const rangeMatch = /^(.+?)\s*(?:-|–|—|to|thru|through)\s*(.+)$/i.exec(part);
    if (rangeMatch) {
      const a = normalizeDayToken(rangeMatch[1]);
      const b = normalizeDayToken(rangeMatch[2]);
      if (!a || !b) return null;
      for (const d of expandDayRange(a, b)) out.add(d);
    } else {
      const d = normalizeDayToken(part);
      if (!d) return null;
      out.add(d);
    }
  }
  return DAY_ORDER.filter((d) => out.has(d));
}

function combineDaySchedule(dayRanges: Map<OsmDay, string[]>): string | null {
  if (dayRanges.size === 0) return null;

  const bySpan = new Map<string, OsmDay[]>();
  for (const day of DAY_ORDER) {
    const ranges = dayRanges.get(day);
    if (!ranges || ranges.length === 0) continue;
    const deduped = [...new Set(ranges)].sort();
    const key = deduped.join(",");
    const list = bySpan.get(key) ?? [];
    list.push(day);
    bySpan.set(key, list);
  }

  if (bySpan.size === 0) return null;
  if (bySpan.size === 1) {
    const [span, days] = [...bySpan.entries()][0];
    if (days.length === 7 && (span === "00:00-24:00" || span === "00:00-00:00")) {
      return "24/7";
    }
  }

  const rules: string[] = [];
  for (const [span, days] of bySpan) {
    rules.push(`${formatDayList(days)} ${span}`);
  }
  return rules.join("; ");
}

function normalizeOpeningHoursEntry(raw: string): string | null {
  const s = raw.trim().replace(/\s+/g, " ");
  if (!s) return null;
  if (/^(?:open\s*)?24\/7$/i.test(s) || /^24\s*hours?$/i.test(s)) return "24/7";

  // Already multiple semicolon-separated rules? Normalize each piece.
  if (s.includes(";")) {
    const parts = s.split(";").map((p) => normalizeOpeningHoursEntry(p)).filter((p): p is string => Boolean(p));
    return parts.length > 0 ? parts.join("; ") : null;
  }

  // Day(s) + time range(s), e.g. "Mo-Fr 9am-5pm" or "Monday - Friday: 8:00 AM - 6:00 PM"
  const m = /^([a-z0-9,\s&.\-–—/]+?)(?::|\s)\s*(\d[\s\S]*)$/i.exec(s);
  if (m) {
    const days = parseDayExpression(m[1]);
    if (days && days.length > 0) {
      const rest = m[2].trim();
      if (/^(?:closed|off)$/i.test(rest)) return `${formatDayList(days)} off`;
      if (/^(?:24\s*hours?|open\s*24\s*hours?)$/i.test(rest)) {
        return days.length === 7 ? "24/7" : `${formatDayList(days)} 00:00-24:00`;
      }
      const ranges = rest
        .split(/\s*(?:,|and)\s*/i)
        .map((r) => parseTimeRange(r))
        .filter((r): r is string => Boolean(r));
      if (ranges.length > 0) {
        if (days.length === 7 && ranges.length === 1 && ranges[0] === "00:00-24:00") return "24/7";
        return `${formatDayList(days)} ${ranges.join(",")}`;
      }
    }
  }

  // Standalone time range without explicit days -> return as-is for checkHours to validate/reject
  const soloRange = parseTimeRange(s);
  if (soloRange) return soloRange;

  return s;
}

interface RawCandidate {
  candidate: string;
  raw: string;
  sourceType: ExtractionSource;
  baseConfidence: Confidence;
  warnings: string[];
}

function collectJsonLdNodes(value: unknown, out: Array<Record<string, unknown>>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdNodes(item, out);
    return;
  }
  const obj = value as Record<string, unknown>;
  out.push(obj);
  for (const key of ["@graph", "mainEntity", "location", "department", "subOrganization"]) {
    if (key in obj) collectJsonLdNodes(obj[key], out);
  }
}

function extractFromOpeningHoursField(val: unknown): RawCandidate[] {
  const rawItems: string[] = [];
  if (typeof val === "string") rawItems.push(val);
  else if (Array.isArray(val)) {
    for (const item of val) {
      if (typeof item === "string") rawItems.push(item);
    }
  }
  if (rawItems.length === 0) return [];

  const normalizedParts: string[] = [];
  for (const item of rawItems) {
    const norm = normalizeOpeningHoursEntry(item);
    if (norm) normalizedParts.push(norm);
  }
  if (normalizedParts.length === 0) return [];

  const combined = normalizedParts.join("; ");
  return [{
    candidate: combined,
    raw: rawItems.join("; "),
    sourceType: "json-ld",
    baseConfidence: "high",
    warnings: [],
  }];
}

function extractFromSpecificationField(val: unknown): RawCandidate[] {
  const specs = Array.isArray(val) ? val : [val];
  const dayRanges = new Map<OsmDay, string[]>();
  const warnings: string[] = [];
  const rawParts: string[] = [];

  for (const entry of specs) {
    if (!entry || typeof entry !== "object") continue;
    const spec = entry as Record<string, unknown>;
    if (spec.validFrom || spec.validThrough) {
      warnings.push("Seasonal validFrom/validThrough present on openingHoursSpecification");
    }

    const dayField = spec.dayOfWeek;
    const dayRawList = Array.isArray(dayField) ? dayField : dayField !== undefined ? [dayField] : [];
    const days: OsmDay[] = [];
    for (const d of dayRawList) {
      if (typeof d !== "string") continue;
      const single = normalizeDayToken(d);
      if (single) {
        days.push(single);
      } else {
        const multi = parseDayExpression(d);
        if (multi) days.push(...multi);
      }
    }
    if (days.length === 0) continue;

    const opensRaw = typeof spec.opens === "string" ? spec.opens.trim() : "";
    const closesRaw = typeof spec.closes === "string" ? spec.closes.trim() : "";
    rawParts.push(`${days.join(",")}: ${opensRaw}-${closesRaw}`);

    if (!opensRaw && !closesRaw) continue;
    // Schema.org represents closed days with opens === "00:00" && closes === "00:00"
    if (opensRaw === "00:00" && closesRaw === "00:00") continue;

    const open = parseTimeToken(opensRaw);
    let close = parseTimeToken(closesRaw);
    if (!open || !close) continue;
    if (close === "00:00" && open !== "00:00") close = "24:00";

    const span = `${open}-${close}`;
    for (const day of days) {
      const list = dayRanges.get(day) ?? [];
      list.push(span);
      dayRanges.set(day, list);
    }
  }

  const combined = combineDaySchedule(dayRanges);
  if (!combined) return [];
  return [{
    candidate: combined,
    raw: rawParts.join("; "),
    sourceType: "json-ld",
    baseConfidence: warnings.length > 0 ? "low" : "high",
    warnings,
  }];
}

function extractJsonLdCandidates(html: string): RawCandidate[] {
  const out: RawCandidate[] = [];
  const scriptRe = /<script\b[^>]*type\s*=\s*(?:"application\/ld\+json"|'application\/ld\+json'|application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(html)) !== null) {
    const body = match[1].trim();
    if (!body) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      continue;
    }
    const nodes: Array<Record<string, unknown>> = [];
    collectJsonLdNodes(parsed, nodes);
    for (const node of nodes) {
      if ("openingHours" in node) {
        out.push(...extractFromOpeningHoursField(node.openingHours));
      }
      if ("openingHoursSpecification" in node) {
        out.push(...extractFromSpecificationField(node.openingHoursSpecification));
      }
    }
  }
  return out;
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&#8203;|&#x200b;|&ZeroWidthSpace;/gi, "")
    .replace(/&amp;/gi, "&")
    .replace(/&ndash;|&#8211;|&#x2013;/gi, "-")
    .replace(/&mdash;|&#8212;|&#x2014;/gi, "-")
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function htmlToLines(html: string): string[] {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/header|\/footer|\/dd|\/dt)\b[^>]*>/gi, "\n")
    .replace(/<(?:td|th)\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  return decodeBasicEntities(cleaned)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const DAY_LINE_RE = /^(?:((?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|mo|tu|we|th|fr|sa|su|daily|every\s*day|weekdays?|weekends?)(?:\s*(?:-|–|—|to|thru|through|,|&|and)\s*(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|mo|tu|we|th|fr|sa|su))*))\s*[:\-–—]?\s+(.+)$/i;

function parseDayScheduleLine(line: string): { days: OsmDay[]; ranges: string[] | "closed" } | null {
  const m = DAY_LINE_RE.exec(line);
  if (!m) return null;
  const days = parseDayExpression(m[1]);
  if (!days || days.length === 0) return null;

  const rest = m[2].trim();
  if (/^(?:closed|off)\b/i.test(rest)) return { days, ranges: "closed" };
  if (/^(?:open\s*)?24\s*hours?\b|^(?:open\s*)?24\/7\b/i.test(rest)) {
    return { days, ranges: ["00:00-24:00"] };
  }

  const rangeParts = rest.split(/\s*(?:,|&|and|\/)\s*/i);
  const ranges: string[] = [];
  for (const part of rangeParts) {
    const r = parseTimeRange(part);
    if (!r) return null;
    ranges.push(r);
  }
  return ranges.length > 0 ? { days, ranges } : null;
}

const NON_OPERATING_HEADING_RE = /\b(?:happy\s+hour|ap[rèe]s(?:\s+ski)?|drink\s+specials?|bar\s+specials?|live\s+music|trivia|karaoke|check[\s-]?in|check[\s-]?out|delivery\s+hours)\b/i;

function extractTextCandidates(html: string): RawCandidate[] {
  const lines = htmlToLines(html);
  const out: RawCandidate[] = [];

  // 1. Collect contiguous blocks of day-schedule lines (e.g., Mon: ..., Tue: ..., Sun: Closed)
  let currentMap = new Map<OsmDay, string[]>();
  let currentRaw: string[] = [];
  let sawAnyDayLine = false;
  let blockIgnored = false;
  let prevContextLine = "";

  const flushBlock = () => {
    if (!sawAnyDayLine) return;
    if (!blockIgnored) {
      const combined = combineDaySchedule(currentMap);
      if (combined) {
        out.push({
          candidate: combined,
          raw: currentRaw.join(" | "),
          sourceType: "text",
          baseConfidence: currentRaw.length >= 2 || currentMap.size >= 5 ? "medium" : "low",
          warnings: [],
        });
      }
    }
    currentMap = new Map<OsmDay, string[]>();
    currentRaw = [];
    sawAnyDayLine = false;
    blockIgnored = false;
  };

  for (const line of lines) {
    // Check explicit OSM-style multi-rule line (e.g., "Mo-Fr 08:00-17:00; Sa 09:00-13:00")
    if (line.includes(";") && /\b(?:mo|tu|we|th|fr|sa|sun?|mon|tue|wed|thu|fri|sat)\b/i.test(line)) {
      flushBlock();
      if (!NON_OPERATING_HEADING_RE.test(prevContextLine) && !NON_OPERATING_HEADING_RE.test(line)) {
        const norm = normalizeOpeningHoursEntry(line);
        if (norm) {
          out.push({
            candidate: norm,
            raw: line,
            sourceType: "text",
            baseConfidence: "medium",
            warnings: [],
          });
        }
      }
      prevContextLine = line;
      continue;
    }

    const parsed = parseDayScheduleLine(line);
    if (parsed) {
      if (!sawAnyDayLine) {
        blockIgnored = NON_OPERATING_HEADING_RE.test(prevContextLine);
      }
      sawAnyDayLine = true;
      currentRaw.push(line);
      if (parsed.ranges !== "closed") {
        for (const d of parsed.days) {
          const existing = currentMap.get(d) ?? [];
          existing.push(...parsed.ranges);
          currentMap.set(d, existing);
        }
      }
      continue;
    }

    // Allow a single header line like "Hours:" inside a block without breaking if empty, otherwise flush
    if (!/^(?:store\s+|business\s+|opening\s+)?hours:?$/i.test(line)) {
      flushBlock();
      prevContextLine = line;
    } else if (!sawAnyDayLine) {
      prevContextLine = line;
    }

    // Check explicit 24/7 mention
    if (/\b(?:open\s*24\s*hours(?:\s*(?:a\s*day|daily|every\s*day))?|open\s*24\/7|hours\s*[:\-]?\s*24\/7)\b/i.test(line)) {
      out.push({
        candidate: "24/7",
        raw: line,
        sourceType: "text",
        baseConfidence: "medium",
        warnings: [],
      });
    }
  }
  flushBlock();

  return out;
}

/**
 * Extracts and strictly validates OSM `opening_hours` candidates from HTML or plain text.
 * Priority: JSON-LD (`openingHours`, `openingHoursSpecification`) first, then structured text hour blocks.
 */
export function extractHoursFromHtml(
  html: string,
  where?: GeoLocation,
): ExtractionResult {
  const rawCandidates = [
    ...extractJsonLdCandidates(html),
    ...extractTextCandidates(html),
  ];

  const validByHours = new Map<string, ExtractedCandidate>();
  const rejected: RejectedCandidate[] = [];

  for (const item of rawCandidates) {
    const checked = checkHours(item.candidate, where);
    const isConcreteSchedule =
      checked.error === null &&
      checked.normalized !== null &&
      /(?:24\/7|\d{1,2}:\d{2})/.test(checked.normalized) &&
      !/"/.test(checked.normalized) &&
      !/&[#a-z0-9]+;/i.test(checked.normalized);
    if (isConcreteSchedule && checked.normalized) {
      const confidence: Confidence =
        item.warnings.length > 0 ? "low" : item.baseConfidence;
      const entry: ExtractedCandidate = {
        hours: checked.normalized,
        sourceType: item.sourceType,
        confidence,
        raw: item.raw,
        warnings: item.warnings,
      };
      const prev = validByHours.get(entry.hours);
      if (
        !prev ||
        CONFIDENCE_RANK[entry.confidence] > CONFIDENCE_RANK[prev.confidence] ||
        (entry.sourceType === "json-ld" && prev.sourceType !== "json-ld")
      ) {
        validByHours.set(entry.hours, entry);
      }
    } else {
      rejected.push({
        raw: item.raw,
        candidate: item.candidate,
        sourceType: item.sourceType,
        error: checked.error ?? "Invalid opening_hours",
        suggestion: checked.suggestion,
      });
    }
  }

  const candidates = [...validByHours.values()].sort((a, b) => {
    const srcDiff = (b.sourceType === "json-ld" ? 1 : 0) - (a.sourceType === "json-ld" ? 1 : 0);
    if (srcDiff !== 0) return srcDiff;
    return CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
  });

  return {
    best: candidates[0] ?? null,
    candidates,
    rejected,
  };
}

export interface FetchWebsiteOptions {
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
  fetcher?: typeof fetch;
  /** When true and the landing page yields no valid hours, check up to 3 same-origin /hours|/contact|/location subpages. */
  followSubpages?: boolean;
  /** Maximum subpages to check when followSubpages is true (default 3). */
  maxSubpages?: number;
}

const SUBPAGE_LINK_RE = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
const SUBPAGE_KEYWORD_RE = /\b(?:hours?|contact|location|locations|visit|about|info|directions)\b/i;

function sameHost(a: URL, b: URL): boolean {
  const norm = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return norm(a.hostname) === norm(b.hostname);
}

/**
 * Discovers same-origin candidate subpages likely to contain opening hours.
 * Prefers links found on the page (hours > location/visit > contact > about),
 * falling back to `/hours` and `/contact` if no matching anchors are found.
 */
export function discoverHoursSubpages(html: string, baseUrl: string, maxSubpages = 3): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const scored = new Map<string, number>();
  const baseKey = base.origin + base.pathname.replace(/\/+$/, "");

  let m: RegExpExecArray | null;
  SUBPAGE_LINK_RE.lastIndex = 0;
  while ((m = SUBPAGE_LINK_RE.exec(html)) !== null) {
    const rawHref = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    const anchorText = m[4].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!rawHref || rawHref.startsWith("#")) continue;
    if (/^(?:mailto:|tel:|javascript:)/i.test(rawHref)) continue;

    let resolved: URL;
    try {
      resolved = new URL(rawHref, base);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
    if (!sameHost(base, resolved)) continue;
    resolved.hash = "";
    const key = resolved.origin + resolved.pathname.replace(/\/+$/, "");
    if (key === baseKey) continue;
    if (/\.(?:pdf|jpg|jpeg|png|gif|webp|svg|css|js|xml|json|zip|mp4)$/i.test(resolved.pathname)) continue;
    if (/(?:happy[\s_-]?hour|\/events?\/|\/dine-drink\/)/i.test(resolved.pathname)) continue;

    const hay = `${resolved.pathname} ${anchorText}`;
    if (!SUBPAGE_KEYWORD_RE.test(hay)) continue;

    let score = 1;
    if (/hours?/i.test(hay)) score = 4;
    else if (/location|visit|directions/i.test(hay)) score = 3;
    else if (/contact/i.test(hay)) score = 2;

    const prev = scored.get(resolved.toString()) ?? 0;
    if (score > prev) scored.set(resolved.toString(), score);
  }

  const ranked = [...scored.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .map(([u]) => u);

  if (ranked.length === 0) {
    for (const fallbackPath of ["/hours", "/contact", "/locations"]) {
      const candidate = new URL(fallbackPath, base.origin).toString();
      if (candidate.replace(/\/+$/, "") !== baseKey) ranked.push(candidate);
    }
  }

  return ranked.slice(0, Math.max(0, maxSubpages));
}

async function fetchHtmlPage(
  url: string,
  options: { timeoutMs: number; maxBytes: number; userAgent: string; fetchFn: typeof fetch },
): Promise<{ html: string; finalUrl: string; httpStatus: number; contentType: string | null }> {
  const response = await options.fetchFn(url, {
    headers: {
      "User-Agent": options.userAgent,
      "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(options.timeoutMs),
  });

  const contentType = response.headers.get("content-type");
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }

  const reader = response.body?.getReader();
  let html = "";
  if (reader) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > options.maxBytes) {
          await reader.cancel();
          const slice = value.subarray(0, value.byteLength - (total - options.maxBytes));
          if (slice.byteLength > 0) chunks.push(slice);
          break;
        }
        chunks.push(value);
      }
    }
    html = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
  } else {
    html = (await response.text()).slice(0, options.maxBytes);
  }

  return {
    html,
    finalUrl: response.url || url,
    httpStatus: response.status,
    contentType,
  };
}

/**
 * Fetches a store's `website` URL (http/https only; never calls phone numbers) and extracts hours.
 * Optionally checks same-origin `/hours`, `/contact`, or `/location` subpages if the landing page has no valid hours.
 */
export async function fetchAndExtractHours(
  rawUrl: string,
  where?: GeoLocation,
  options: FetchWebsiteOptions = {},
): Promise<FetchWebsiteResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid website URL: ${rawUrl}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Only http/https website URLs are allowed (got ${parsedUrl.protocol})`);
  }

  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const userAgent =
    options.userAgent ?? "PieTownHoursMCP/0.1 (+https://github.com/pie-town)";
  const fetchFn = options.fetcher ?? fetch;

  const landing = await fetchHtmlPage(parsedUrl.toString(), {
    timeoutMs,
    maxBytes,
    userAgent,
    fetchFn,
  });

  const extracted = extractHoursFromHtml(landing.html, where);
  if (extracted.best || !options.followSubpages) {
    return {
      url: parsedUrl.toString(),
      finalUrl: landing.finalUrl,
      httpStatus: landing.httpStatus,
      contentType: landing.contentType,
      ...extracted,
    };
  }

  const subpages = discoverHoursSubpages(
    landing.html,
    landing.finalUrl,
    options.maxSubpages ?? 3,
  );
  const checkedSubpages: string[] = [];

  for (const subUrl of subpages) {
    checkedSubpages.push(subUrl);
    try {
      const subPage = await fetchHtmlPage(subUrl, {
        timeoutMs: Math.min(timeoutMs, 7_000),
        maxBytes,
        userAgent,
        fetchFn,
      });
      const subExtracted = extractHoursFromHtml(subPage.html, where);
      if (subExtracted.best) {
        return {
          url: parsedUrl.toString(),
          finalUrl: subPage.finalUrl,
          httpStatus: subPage.httpStatus,
          contentType: subPage.contentType,
          checkedSubpages,
          ...subExtracted,
        };
      }
    } catch {
      // Ignore failed subpages and keep trying remaining candidates.
    }
  }

  return {
    url: parsedUrl.toString(),
    finalUrl: landing.finalUrl,
    httpStatus: landing.httpStatus,
    contentType: landing.contentType,
    checkedSubpages,
    ...extracted,
  };
}
