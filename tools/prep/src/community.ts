// Import of community resupply spreadsheets (CSV). Column names are matched
// loosely (see FIELDS). Rows that match an OSM POI by name and location
// update it; the rest become new `sheet:<slug>` POIs placed on the route.

import { normalizeName, PASS_GAP_M } from "./build.ts";
import { haversineM, M_PER_MILE, type LatLon } from "./geo.ts";
import { baseId, type PoiExtra } from "./overrides.ts";
import { pointAtAlong, type Route, type SegmentIndex } from "./route.ts";
import type { Category, Poi } from "./schema.ts";

/** A route passes one stop at most this many times (ids #p2…#p9); the server refuses more. */
export const MAX_PASSES = 9;

const FIELDS = {
  name: ["name", "store", "business", "place", "location"],
  lat: ["lat", "latitude"],
  lon: ["lon", "lng", "long", "longitude"],
  mile: ["routemile", "mile", "mi", "miles"],
  hours: ["hours", "openinghours"],
  notes: ["notes", "note", "comments", "comment"],
  verified: ["hoursverifiedat", "verifiedat", "verified", "lastverified", "checked", "date"],
  phone: ["phone", "phonenumber", "tel"],
  town: ["town", "city"],
  category: ["category", "type", "kind"],
} as const;

/** Max distance for a name match with coordinates / with a route mile. */
const MATCH_M = 2000;
const MATCH_MI = 2;
/** Sheet stores can be in town, off the route: wider corridor for new POIs. */
const SHEET_CORRIDOR_M = 5000;
/** Fuzzy (word-overlap) name matches only count this close. */
const FUZZY_MATCH_M = 500;
/** Same category this close = same place, whatever the names (e.g. "Lodging Options" on a motel). */
const SAME_SPOT_M = 25;
/** Water points rarely share names across sources ("Savery Creek" vs "Drinking water"): match by distance alone. */
const WATER_MATCH_M = 150;

export interface CommunityReport {
  rows: number;
  matched: number;
  added: number;
  offRoute: string[];
  noLocation: string[];
  unparsedHours: Array<{ name: string; hours: string }>;
}

export interface CommunityOptions {
  tzLookup: (lat: number, lon: number) => string;
  checkHours: (h: string) => string | null;
  /** Id prefix for POIs this source adds (default "sheet" → `sheet:<slug>`). */
  idPrefix?: string;
}

function pick(r: Record<string, string>, keys: readonly string[]): string {
  for (const k of keys) if (r[k]) return r[k];
  return "";
}

export function categoryOf(s: string): Category {
  const t = s.toLowerCase();
  if (/water|spring|tap|spigot/.test(t)) return "water";
  if (/motel|hotel|lodg|camp|inn|cabin|hostel|b&b/.test(t)) return "lodging";
  if (/bike|bicycle|cycle/.test(t)) return "bike";
  return "food";
}

/** YYYY-MM-DD, or US M/D/YYYY (or M/D/YY) → YYYY-MM-DD; else null. */
export function toIsoDate(s: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

function namesMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a));
}

/** Words that don't identify a business. */
const FILLER = new Set(
  "the and of a at on in store shop market grocery cafe restaurant inn motel lodge hotel co company general convenience food foods options".split(" "),
);

function keyWords(normalized: string): Set<string> {
  return new Set(normalized.split(" ").filter((w) => w.length > 1 && !FILLER.has(w)));
}

/** Most identifying words shared: "heavens peak organic market" ~ "heavens peak organics market". */
export function fuzzyNamesMatch(a: string, b: string): boolean {
  const A = keyWords(a);
  const B = keyWords(b);
  if (A.size === 0 || B.size === 0) return false;
  let shared = 0;
  for (const w of A) if (B.has(w) || [...B].some((v) => v.length >= 5 && w.length >= 5 && (v.startsWith(w) || w.startsWith(v)))) shared++;
  return shared / Math.min(A.size, B.size) > 0.5;
}

function appendNote(existing: string | null, add: string): string {
  if (!existing) return add;
  return existing.split("; ").includes(add) ? existing : `${existing}; ${add}`;
}

/** Updates `pois` and `extras` in place and re-sorts `pois` by route mile. */
export function importCommunity(
  pois: Poi[],
  extras: Map<string, PoiExtra>,
  route: Route,
  index: SegmentIndex,
  rows: Array<Record<string, string>>,
  opts: CommunityOptions,
): CommunityReport {
  const report: CommunityReport = { rows: 0, matched: 0, added: 0, offRoute: [], noLocation: [], unparsedHours: [] };
  const usedIds = new Set(pois.map((p) => p.id));

  for (const r of rows) {
    const name = pick(r, FIELDS.name);
    if (!name) continue;
    report.rows++;
    const lat = Number(pick(r, FIELDS.lat));
    const lon = Number(pick(r, FIELDS.lon));
    const pos: LatLon | null =
      pick(r, FIELDS.lat) && pick(r, FIELDS.lon) && Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
    const mileText = pick(r, FIELDS.mile);
    const mile = mileText ? Number(mileText.replace(/[^\d.]/g, "")) : NaN;
    const category = categoryOf(pick(r, FIELDS.category));
    const hoursText = pick(r, FIELDS.hours);
    const verified = toIsoDate(pick(r, FIELDS.verified));
    const notes = pick(r, FIELDS.notes);
    const phone = pick(r, FIELDS.phone) || null;
    const town = pick(r, FIELDS.town) || null;

    let hours: string | null = null;
    let hoursNote: string | null = null;
    if (hoursText) {
      if (opts.checkHours(hoursText) === null) hours = hoursText;
      else {
        hoursNote = `Sheet hours: ${hoursText}`;
        report.unparsedHours.push({ name, hours: hoursText });
      }
    }

    // --- Match an existing POI: same category, compatible name, close by.
    const key = normalizeName(name);
    const nameHits = pois.filter((p) => p.category === category && namesMatch(normalizeName(p.name), key));
    let best: Poi | undefined;
    if (pos) {
      let bestD = MATCH_M;
      for (const p of nameHits) {
        const d = haversineM(p, pos);
        if (d <= bestD) [best, bestD] = [p, d];
      }
    } else if (Number.isFinite(mile)) {
      let bestD = MATCH_MI;
      for (const p of nameHits) {
        const d = Math.abs(p.routeMile - mile);
        if (d <= bestD) [best, bestD] = [p, d];
      }
    } else if (new Set(nameHits.map((p) => baseId(p.id))).size === 1) {
      best = nameHits[0];
    }
    // Names that are close but not substrings, near each other.
    if (!best && pos) {
      let bestD = FUZZY_MATCH_M;
      for (const p of pois) {
        if (p.category !== category || !fuzzyNamesMatch(normalizeName(p.name), key)) continue;
        const d = haversineM(p, pos);
        if (d <= bestD) [best, bestD] = [p, d];
      }
    }
    // Same spot, any name; water within a wider radius (names rarely agree).
    if (!best && pos) {
      let bestD = category === "water" ? WATER_MATCH_M : SAME_SPOT_M;
      for (const p of pois) {
        if (p.category !== category) continue;
        const d = haversineM(p, pos);
        if (d <= bestD) [best, bestD] = [p, d];
      }
    }

    if (best) {
      const id = baseId(best.id);
      for (const p of pois.filter((q) => baseId(q.id) === id)) {
        if (hours) {
          p.hours = hours;
          p.hoursSource = "community_sheet";
          p.hoursVerifiedAt = verified;
        }
        if (normalizeName(p.name) !== key) p.notes = appendNote(p.notes, `Also listed as "${name}"`);
        if (hoursNote) p.notes = appendNote(p.notes, hoursNote);
        if (notes) p.notes = appendNote(p.notes, notes);
      }
      const x = extras.get(id);
      if (x) {
        x.phone ??= phone;
        x.town ??= town;
      } else extras.set(id, { phone, town, website: null });
      report.matched++;
      continue;
    }

    // --- New POI from the sheet.
    let placements: Array<{ pos: LatLon; alongM: number; distM: number }>;
    if (pos) {
      placements = index.snap(pos, SHEET_CORRIDOR_M, PASS_GAP_M).map((s) => ({ pos, ...s }));
      if (placements.length === 0) {
        report.offRoute.push(name);
        continue;
      }
    } else if (Number.isFinite(mile) && mile >= 0 && mile * M_PER_MILE <= route.lengthM + M_PER_MILE) {
      const alongM = Math.min(mile * M_PER_MILE, route.lengthM);
      placements = [{ pos: pointAtAlong(route, alongM), alongM, distM: 0 }];
    } else {
      report.noLocation.push(name);
      continue;
    }

    const slug = key.replace(/ /g, "-") || `row-${report.rows}`;
    const prefix = opts.idPrefix ?? "sheet";
    let base = `${prefix}:${slug}`;
    for (let n = 2; usedIds.has(base); n++) base = `${prefix}:${slug}-${n}`;
    const noteText = [hoursNote, notes || null].filter(Boolean).join("; ") || null;
    placements.slice(0, MAX_PASSES).forEach((pl, k) => {
      const id = `${base}${k > 0 ? `#p${k + 1}` : ""}`;
      usedIds.add(id);
      pois.push({
        id,
        name,
        category,
        lat: Math.round(pl.pos.lat * 1e6) / 1e6,
        lon: Math.round(pl.pos.lon * 1e6) / 1e6,
        routeMile: Math.round((pl.alongM / M_PER_MILE) * 100) / 100,
        detourM: Math.round(pl.distM),
        tz: opts.tzLookup(pl.pos.lat, pl.pos.lon),
        hours,
        hoursSource: hours ? "community_sheet" : null,
        hoursVerifiedAt: hours ? verified : null,
        notes: noteText,
        lastStatus: null,
      });
    });
    extras.set(base, { phone, town, website: null });
    report.added++;
  }

  pois.sort((a, b) => a.routeMile - b.routeMile || a.id.localeCompare(b.id));
  return report;
}
