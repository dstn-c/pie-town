// Phone-call checklist ⇄ overrides. The checklist CSV that the prep run
// writes is also the file you edit and pass back with --overrides: fill in
// the edit columns (hours, hoursVerifiedAt, hoursSource, notes, closed) and
// leave the rest alone. Blank edit cells mean "no change".

import type { HoursSource, Poi } from "./schema.ts";

export interface PoiExtra {
  town: string | null;
  phone: string | null;
  website: string | null;
}

/** Read-only context columns, then the edit columns. */
export const CHECKLIST_COLUMNS = [
  "id",
  "name",
  "category",
  "routeMile",
  "town",
  "phone",
  "website",
  "status",
  "currentHours",
  "currentSource",
  "currentVerifiedAt",
  "currentNotes",
  "hours",
  "hoursVerifiedAt",
  "hoursSource",
  "notes",
  "closed",
] as const;

const EDIT_KEYS = ["hours", "hoursverifiedat", "hourssource", "notes", "closed"] as const;
const SOURCES: ReadonlySet<string> = new Set<HoursSource>(["osm", "phone_call", "rider_report", "community_sheet"]);
const CHECKLIST_CATEGORIES: ReadonlySet<string> = new Set(["food", "lodging", "bike"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const YES = /^(y|yes|true|x|1)$/i;

/** Id without the out-and-back pass suffix: overrides apply to every pass. */
export function baseId(id: string): string {
  return id.replace(/#p\d+$/, "");
}

export interface OverrideReport {
  applied: number;
  unknownIds: string[];
  closed: string[];
  errors: Array<{ id: string; error: string }>;
}

/**
 * Applies override rows (records keyed by normalized header, see csv.readTable)
 * to the POIs in place. Returns the set of base ids marked permanently closed;
 * the caller removes those from the JSON after writing the checklist.
 */
export function applyOverrides(
  pois: Poi[],
  rows: Array<Record<string, string>>,
  checkHours: (h: string) => string | null,
): { closedIds: Set<string>; report: OverrideReport } {
  const byBase = new Map<string, Poi[]>();
  for (const p of pois) {
    const k = baseId(p.id);
    byBase.set(k, [...(byBase.get(k) ?? []), p]);
  }
  const report: OverrideReport = { applied: 0, unknownIds: [], closed: [], errors: [] };
  const closedIds = new Set<string>();

  for (const row of rows) {
    const id = row.id;
    if (!id || !EDIT_KEYS.some((k) => row[k])) continue;
    const targets = byBase.get(id);
    if (!targets) {
      report.unknownIds.push(id);
      continue;
    }
    const err = (e: string) => report.errors.push({ id, error: e });

    let hours: string | undefined;
    if (row.hours) {
      const e = checkHours(row.hours);
      if (e) err(`hours "${row.hours}" not applied: ${e}`);
      else hours = row.hours;
    }
    let verifiedAt: string | undefined;
    if (row.hoursverifiedat) {
      if (ISO_DATE.test(row.hoursverifiedat)) verifiedAt = row.hoursverifiedat;
      else err(`hoursVerifiedAt "${row.hoursverifiedat}" must be YYYY-MM-DD`);
    }
    let source: HoursSource | undefined;
    if (row.hourssource) {
      if (SOURCES.has(row.hourssource)) source = row.hourssource as HoursSource;
      else err(`hoursSource "${row.hourssource}" must be one of ${[...SOURCES].join(", ")}`);
    } else if (hours !== undefined || verifiedAt !== undefined) {
      source = "phone_call";
    }

    for (const p of targets) {
      if (hours !== undefined) p.hours = hours;
      if (verifiedAt !== undefined) p.hoursVerifiedAt = verifiedAt;
      if (source !== undefined) p.hoursSource = source;
      if (row.notes) p.notes = row.notes;
    }
    if (row.closed && YES.test(row.closed)) {
      closedIds.add(id);
      report.closed.push(id);
    }
    report.applied++;
  }
  return { closedIds, report };
}

function status(p: Poi, badHours: ReadonlySet<string>): string {
  if (!p.hours) return "no hours";
  if (badHours.has(p.hours)) return "hours unparseable";
  if (p.hoursVerifiedAt) return `verified ${p.hoursVerifiedAt}`;
  return `unverified (${p.hoursSource ?? "?"})`;
}

/**
 * Checklist rows: food, lodging and bike POIs, plus any POI that already has
 * edits (e.g. a water note), first pass only, in route order. Edit columns are pre-filled from `overrideRows`, so the newest
 * checklist always carries every edit made so far; override rows whose POI
 * no longer appears are kept at the end so nothing is lost.
 */
export function makeChecklist(
  pois: Poi[],
  extras: Map<string, PoiExtra>,
  overrideRows: Array<Record<string, string>> = [],
  /** opening_hours values known not to parse. */
  badHours: ReadonlySet<string> = new Set(),
): Array<Record<string, string | number | null>> {
  const prior = new Map(overrideRows.filter((r) => r.id && EDIT_KEYS.some((k) => r[k])).map((r) => [r.id, r]));
  const rows: Array<Record<string, string | number | null>> = [];
  const seen = new Set<string>();

  for (const p of pois) {
    const id = baseId(p.id);
    if (seen.has(id) || !(CHECKLIST_CATEGORIES.has(p.category) || prior.has(id))) continue;
    seen.add(id);
    const x = extras.get(id);
    const o = prior.get(id);
    rows.push({
      id,
      name: p.name,
      category: p.category,
      routeMile: p.routeMile,
      town: x?.town ?? null,
      phone: x?.phone ?? null,
      website: x?.website ?? null,
      status: status(p, badHours),
      currentHours: p.hours,
      currentSource: p.hoursSource,
      currentVerifiedAt: p.hoursVerifiedAt,
      currentNotes: p.notes,
      hours: o?.hours ?? null,
      hoursVerifiedAt: o?.hoursverifiedat ?? null,
      hoursSource: o?.hourssource ?? null,
      notes: o?.notes ?? null,
      closed: o?.closed ?? null,
    });
  }

  for (const o of overrideRows) {
    if (!prior.has(o.id) || seen.has(o.id)) continue;
    seen.add(o.id);
    rows.push({
      id: o.id,
      name: o.name ?? null,
      category: o.category ?? null,
      routeMile: o.routemile ?? null,
      town: o.town ?? null,
      phone: o.phone ?? null,
      website: o.website ?? null,
      status: "not found in this run",
      currentHours: null,
      currentSource: null,
      currentVerifiedAt: null,
      currentNotes: null,
      hours: o.hours ?? null,
      hoursVerifiedAt: o.hoursverifiedat ?? null,
      hoursSource: o.hourssource ?? null,
      notes: o.notes ?? null,
      closed: o.closed ?? null,
    });
  }
  return rows;
}
