import { MAX_PASSES, M_PER_MILE, PASS_GAP_M, SegmentIndex, type Route } from "../prep/index.ts";
import { toRoutePoi, type Category, type HoursSource, type RoutePoi, type StopFix } from "./types.ts";

const VALID_CATEGORIES = new Set<string>(["food", "water", "lodging", "bike"]);
const VALID_SOURCES = new Set<string>(["osm", "phone_call", "rider_report", "community_sheet"]);
const PASS_SUFFIX = /#p\d+$/;

function isValidTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseFixesPayload(raw: unknown): StopFix[] {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { stops?: unknown }).stops)) {
    throw new Error("Invalid fixes payload");
  }
  const out: StopFix[] = [];
  for (const item of (raw as { stops: unknown[] }).stops) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.lat !== "number" || typeof r.lon !== "number") continue;
    out.push({
      id: r.id,
      name: typeof r.name === "string" ? r.name : "",
      category: typeof r.category === "string" ? r.category : "",
      lat: r.lat,
      lon: r.lon,
      tz: typeof r.tz === "string" ? r.tz : "UTC",
      hours: typeof r.hours === "string" ? r.hours : null,
      hoursSource: typeof r.hoursSource === "string" ? r.hoursSource : null,
      hoursVerifiedAt: typeof r.hoursVerifiedAt === "string" ? r.hoursVerifiedAt : null,
      notes: typeof r.notes === "string" ? r.notes : null,
      phone: typeof r.phone === "string" ? r.phone : r.phone === null ? null : undefined,
      closed: r.closed === true,
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : undefined,
    });
  }
  return out;
}

/**
 * Applies riders' fixes from `GET /fixes` on top of OSM-matched route POIs.
 * Mirrors `karoo/core/match/Fixes.kt`.
 */
export function applyFixes(
  route: Route,
  pois: readonly RoutePoi[],
  fixes: readonly StopFix[],
  corridorM = 1000,
): RoutePoi[] {
  if (fixes.length === 0) return [...pois];
  const byId = new Map<string, StopFix>();
  for (const f of fixes) byId.set(f.id, f);

  const prevExtrasById = new Map<string, { phone?: string | null; website?: string | null; town?: string | null }>();
  for (const p of pois) {
    const base = p.id.replace(PASS_SUFFIX, "");
    if (!prevExtrasById.has(base)) {
      prevExtrasById.set(base, { phone: p.phone ?? null, website: p.website ?? null, town: p.town ?? null });
    }
  }

  const out: RoutePoi[] = pois.filter((p) => !byId.has(p.id.replace(PASS_SUFFIX, "")));
  const index = new SegmentIndex(route);

  for (const f of fixes) {
    if (f.closed || !VALID_CATEGORIES.has(f.category) || !isValidTz(f.tz)) continue;
    const passes = index.snap({ lat: f.lat, lon: f.lon }, corridorM, PASS_GAP_M).slice(0, MAX_PASSES);
    const source: HoursSource | null =
      f.hoursSource && VALID_SOURCES.has(f.hoursSource) ? (f.hoursSource as HoursSource) : null;
    const preserved = prevExtrasById.get(f.id);

    passes.forEach((pass, k) => {
      const id = k === 0 ? f.id : `${f.id}#p${k + 1}`;
      out.push(
        toRoutePoi(
          {
            id,
            name: f.name || f.id,
            category: f.category as Category,
            lat: f.lat,
            lon: f.lon,
            routeMile: Math.round((pass.alongM / M_PER_MILE) * 100) / 100,
            detourM: Math.round(pass.distM),
            tz: f.tz,
            hours: f.hours,
            hoursSource: source,
            hoursVerifiedAt: f.hoursVerifiedAt,
            notes: f.notes,
            lastStatus: null,
          },
          {
            phone: f.phone !== undefined ? f.phone : (preserved?.phone ?? null),
            website: preserved?.website ?? null,
            town: preserved?.town ?? null,
          },
        ),
      );
    });
  }

  out.sort((a, b) => a.routeMile - b.routeMile || a.id.localeCompare(b.id));
  return out;
}
