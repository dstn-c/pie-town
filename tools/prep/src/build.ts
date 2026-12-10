// Pure pipeline: route + OSM elements → route data JSON (PLAN.md §6) + report.
// No I/O here; the time zone lookup and hours checker are passed in.

import { classify, type Classified } from "./classify.ts";
import { haversineM, M_PER_MILE, type LatLon } from "./geo.ts";
import type { OsmElement } from "./overpass.ts";
import { SegmentIndex, type Route } from "./route.ts";
import type { PoiExtra } from "./overrides.ts";
import type { Category, Poi, RouteData } from "./schema.ts";

/** A route passes one stop at most this many times (ids #p2…#p9); the server refuses more. */
export const MAX_PASSES = 9;

export const DEDUPE_RADIUS_M = 50;
export const PASS_GAP_M = 5 * M_PER_MILE;
/** Categories where missing hours are worth a phone call. Water taps usually have none. */
const HOURS_EXPECTED: ReadonlySet<Category> = new Set(["food", "lodging", "bike"]);

export interface BuildInput {
  route: Route;
  elements: OsmElement[];
  routeId: string;
  version: number;
  generatedAt: string;
  corridorM: number;
  tzLookup: (lat: number, lon: number) => string;
  /** Returns null if the opening_hours value parses, else an error message. */
  checkHours: (hours: string) => string | null;
}

export interface BuildReport {
  elements: number;
  candidates: number;
  merged: number;
  outsideCorridor: number;
  byCategory: Record<Category, number>;
  missingHours: Array<{ id: string; name: string; routeMile: number }>;
  invalidHours: Array<{ id: string; name: string; hours: string; error: string }>;
}

interface Candidate {
  osmKey: string;
  multi: boolean;
  cls: Classified;
  pos: LatLon;
  tags: Record<string, string>;
  notes: string[];
}

export function normalizeName(s: string | undefined): string {
  return (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]s\b/g, "s") // "Lambkin's" → "lambkins", not "lambkin s"
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function score(c: Candidate): number {
  return (c.tags.opening_hours ? 1000 : 0) + (c.tags.name ? 100 : 0) + Object.keys(c.tags).length;
}

/** Merges same-category candidates within DEDUPE_RADIUS_M that share a normalized name. */
export function dedupe(cands: Candidate[]): { kept: Candidate[]; merged: number } {
  const kept: Candidate[] = [];
  let merged = 0;
  const dLat = DEDUPE_RADIUS_M / 111_000;
  for (const c of cands) {
    const name = normalizeName(c.tags.name);
    const dup = kept.find(
      (k) =>
        k.cls.category === c.cls.category &&
        Math.abs(k.pos.lat - c.pos.lat) < dLat &&
        normalizeName(k.tags.name) === name &&
        haversineM(k.pos, c.pos) <= DEDUPE_RADIUS_M,
    );
    if (!dup) {
      kept.push(c);
      continue;
    }
    merged++;
    const notes = [...new Set([...dup.notes, ...c.notes])];
    if (score(c) > score(dup)) Object.assign(dup, c);
    dup.notes = notes;
  }
  return { kept, merged };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface BuildResult {
  data: RouteData;
  report: BuildReport;
  /** Contact details for the checklist, keyed by POI id without pass suffix. */
  extras: Map<string, PoiExtra>;
}

export function buildRouteData(input: BuildInput): BuildResult {
  const { route, elements, corridorM, tzLookup, checkHours } = input;

  const candidates: Candidate[] = [];
  for (const el of elements) {
    const pos = el.lat !== undefined && el.lon !== undefined ? { lat: el.lat, lon: el.lon } : el.center;
    if (!pos) continue;
    const tags = el.tags ?? {};
    const classes = classify(tags);
    for (const cls of classes) {
      candidates.push({
        osmKey: `${el.type}/${el.id}`,
        multi: classes.length > 1,
        cls,
        pos,
        tags,
        notes: cls.note ? [cls.note] : [],
      });
    }
  }

  const { kept, merged } = dedupe(candidates);
  const index = new SegmentIndex(route);

  const report: BuildReport = {
    elements: elements.length,
    candidates: candidates.length,
    merged,
    outsideCorridor: 0,
    byCategory: { food: 0, water: 0, lodging: 0, bike: 0 },
    missingHours: [],
    invalidHours: [],
  };

  const pois: Poi[] = [];
  const extras = new Map<string, PoiExtra>();
  for (const c of kept) {
    const passes = index.snap(c.pos, corridorM, PASS_GAP_M);
    if (passes.length === 0) {
      report.outsideCorridor++;
      continue;
    }
    const { tags, cls } = c;
    const name = tags.name ?? tags.brand ?? cls.defaultName;
    const hours = tags.opening_hours?.trim() || null;
    const checkDate = tags["check_date:opening_hours"] ?? tags.check_date;
    const tz = tzLookup(c.pos.lat, c.pos.lon);
    const hoursError = hours ? checkHours(hours) : null;

    const base = `osm:${c.osmKey}${c.multi ? `#${cls.category}` : ""}`;
    extras.set(base, {
      town: tags["addr:city"] ?? tags["addr:place"] ?? null,
      phone: tags.phone ?? tags["contact:phone"] ?? null,
      website: tags.website ?? tags["contact:website"] ?? null,
    });

    passes.slice(0, MAX_PASSES).forEach((pass, k) => {
      const id = `${base}${k > 0 ? `#p${k + 1}` : ""}`;
      const routeMile = Math.round((pass.alongM / M_PER_MILE) * 100) / 100;
      pois.push({
        id,
        name,
        category: cls.category,
        lat: c.pos.lat,
        lon: c.pos.lon,
        routeMile,
        detourM: Math.round(pass.distM),
        tz,
        hours,
        hoursSource: hours ? "osm" : null,
        hoursVerifiedAt: hours && checkDate && ISO_DATE.test(checkDate) ? checkDate : null,
        notes: c.notes.length ? c.notes.join("; ") : null,
        lastStatus: null,
      });
      report.byCategory[cls.category]++;
      if (!hours && HOURS_EXPECTED.has(cls.category)) report.missingHours.push({ id, name, routeMile });
      if (hours && hoursError) report.invalidHours.push({ id, name, hours, error: hoursError });
    });
  }

  pois.sort((a, b) => a.routeMile - b.routeMile || a.id.localeCompare(b.id));
  report.missingHours.sort((a, b) => a.routeMile - b.routeMile);

  return {
    data: {
      routeId: input.routeId,
      version: input.version,
      generatedAt: input.generatedAt,
      timezoneStrategy: "per-poi",
      pois,
    },
    report,
    extras,
  };
}
