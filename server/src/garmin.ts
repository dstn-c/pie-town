// Ultra-compact plain-text feed builder for Garmin Connect IQ (Edge 530+ Data Fields).
//
// Wire format (text/plain; charset=utf-8, LF-separated, no trailing newline):
//   Line 1:  v1|<routeId>|<version>|<lastMile>
//   Line 2+: <cat>|<routeMile>|<detourM>|<name>|<spans>[|<lat4>|<lon4>]
//
// Designed to keep a 20-stop response well under 3 KB so it fits comfortably inside an
// Edge 530 Background Service's ~16-20 KB RAM budget without JSON dictionary parsing.

export type GarminCategoryCode = "F" | "W" | "L" | "B";

export interface RoutePoi {
  id?: string;
  name: string;
  category: string;
  routeMile: number;
  lat?: number | null;
  lon?: number | null;
  detourM?: number | null;
  open?: Array<[number, number]> | null;
}

export interface RouteDocument {
  routeId: string;
  version: number;
  hoursWindow?: [number, number] | null;
  pois: RoutePoi[];
}

export interface GarminFeedOptions {
  /** Override routeId (defaults to doc.routeId). */
  routeId?: string;
  /** Override version (defaults to doc.version). */
  version?: number;
  /** Route's last mile (defaults to max routeMile in doc.pois, or 0). */
  lastMile?: number | null;
  /** Only include stops with routeMile >= fromMile (default 0). */
  fromMile?: number;
  /** Optional rider GPS latitude to snap starting mile when fromMile is 0. */
  lat?: number | null;
  /** Optional rider GPS longitude to snap starting mile when fromMile is 0. */
  lon?: number | null;
  /** Append `|<lat4>|<lon4>` to each stop line for on-device GPS distance computation. */
  includeCoords?: boolean;
  /** Maximum stops to emit (1..30, default 20). */
  limit?: number;
  /** Current time in UTC epoch minutes (default Math.floor(Date.now() / 60000)). */
  nowMin?: number;
  /** Allowed category codes (default all F, W, L, B). */
  categories?: ReadonlySet<GarminCategoryCode>;
  /** Maximum upcoming open spans per stop (default 4). */
  maxSpans?: number;
}

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 30;
export const DEFAULT_MAX_SPANS = 4;
export const MAX_NAME_LEN = 22;
export const ALL_CATEGORIES: ReadonlySet<GarminCategoryCode> = new Set(["F", "W", "L", "B"]);
export const ROUTE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const CATEGORY_MAP: Record<string, GarminCategoryCode> = {
  food: "F",
  water: "W",
  lodging: "L",
  bike: "B",
};

export function categoryCode(category: string): GarminCategoryCode | null {
  return CATEGORY_MAP[category] ?? null;
}

/**
 * Sanitize a stop name for the pipe/newline-delimited wire format:
 * replace `|`, `\r`, `\n` with spaces, collapse whitespace, trim, cap at 22 chars.
 */
export function sanitizeName(name: string, maxLen = MAX_NAME_LEN): string {
  return name
    .replace(/[|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .trimEnd();
}

/**
 * Format a POI's pre-expanded UTC epoch-minute open spans for the Garmin feed:
 * - Array with spans where `end > nowMin`: up to `maxSpans` (default 4) formatted as `start-end,start-end`
 * - Array with no future spans: `C` if `nowMin` is inside `hoursWindow` (`[start, end)`), else `U`
 * - Null/undefined (no hours or unreadable): `U`
 */
export function formatSpans(
  open: RoutePoi["open"],
  hoursWindow: RouteDocument["hoursWindow"],
  nowMin: number,
  maxSpans = DEFAULT_MAX_SPANS,
): string {
  if (!Array.isArray(open)) return "U";

  const cap = Math.max(1, Math.floor(maxSpans));
  const upcoming: Array<[number, number]> = [];
  for (const span of open) {
    if (
      Array.isArray(span) &&
      span.length >= 2 &&
      typeof span[0] === "number" &&
      typeof span[1] === "number" &&
      Number.isFinite(span[0]) &&
      Number.isFinite(span[1]) &&
      span[1] > nowMin &&
      span[1] > span[0]
    ) {
      upcoming.push([Math.round(span[0]), Math.round(span[1])]);
    }
  }

  if (upcoming.length > 0) {
    upcoming.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return upcoming
      .slice(0, cap)
      .map(([s, e]) => `${s}-${e}`)
      .join(",");
  }

  const inWindow =
    Array.isArray(hoursWindow) &&
    hoursWindow.length >= 2 &&
    typeof hoursWindow[0] === "number" &&
    typeof hoursWindow[1] === "number" &&
    Number.isFinite(hoursWindow[0]) &&
    Number.isFinite(hoursWindow[1]) &&
    nowMin >= hoursWindow[0] &&
    nowMin < hoursWindow[1];

  return inWindow ? "C" : "U";
}

export function parseGarminQuery(
  params: URLSearchParams,
  defaultNowMin = Math.floor(Date.now() / 60_000),
): {
  fromMile: number;
  lat: number | null;
  lon: number | null;
  includeCoords: boolean;
  limit: number;
  nowMin: number;
  categories: ReadonlySet<GarminCategoryCode>;
} {
  const rawFrom = params.get("from");
  const parsedFrom = rawFrom != null && rawFrom.trim() !== "" ? Number(rawFrom) : 0;
  const fromMile = Number.isFinite(parsedFrom) && parsedFrom > 0 ? parsedFrom : 0;

  const rawLat = params.get("lat");
  const rawLon = params.get("lon");
  const pLat = rawLat != null && rawLat.trim() !== "" ? Number(rawLat) : NaN;
  const pLon = rawLon != null && rawLon.trim() !== "" ? Number(rawLon) : NaN;
  const validGps =
    Number.isFinite(pLat) &&
    Number.isFinite(pLon) &&
    pLat >= -90 &&
    pLat <= 90 &&
    pLon >= -180 &&
    pLon <= 180 &&
    !(pLat === 0 && pLon === 0);
  const lat = validGps ? pLat : null;
  const lon = validGps ? pLon : null;
  const includeCoords = params.get("coords") === "1";

  const rawLimit = params.get("limit");
  const parsedLimit = rawLimit != null && rawLimit.trim() !== "" ? Number(rawLimit) : DEFAULT_LIMIT;
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(MAX_LIMIT, Math.floor(parsedLimit)))
    : DEFAULT_LIMIT;

  const rawNow = params.get("now");
  const parsedNow = rawNow != null && rawNow.trim() !== "" ? Number(rawNow) : defaultNowMin;
  const nowMin = Number.isFinite(parsedNow) ? Math.floor(parsedNow) : defaultNowMin;

  const rawCat = params.get("cat");
  let categories: ReadonlySet<GarminCategoryCode> = ALL_CATEGORIES;
  if (rawCat != null && rawCat.trim() !== "") {
    const set = new Set<GarminCategoryCode>();
    for (const ch of rawCat.toUpperCase()) {
      if (ch === "F" || ch === "W" || ch === "L" || ch === "B") set.add(ch);
    }
    categories = set;
  }

  return { fromMile, lat, lon, includeCoords, limit, nowMin, categories };
}

const EARTH_MILES = 3958.7613;
const GPS_SNAP_MAX_MILES = 25;

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function formatGarminFeed(doc: RouteDocument, opts: GarminFeedOptions = {}): string {
  const routeId = opts.routeId ?? doc.routeId;
  const version = opts.version ?? doc.version;
  let fromMile = typeof opts.fromMile === "number" && Number.isFinite(opts.fromMile) && opts.fromMile > 0 ? opts.fromMile : 0;
  const limit = typeof opts.limit === "number" && Number.isFinite(opts.limit)
    ? Math.max(1, Math.min(MAX_LIMIT, Math.floor(opts.limit)))
    : DEFAULT_LIMIT;
  const nowMin = typeof opts.nowMin === "number" && Number.isFinite(opts.nowMin)
    ? Math.floor(opts.nowMin)
    : Math.floor(Date.now() / 60_000);
  const categories = opts.categories ?? ALL_CATEGORIES;
  const maxSpans = opts.maxSpans ?? DEFAULT_MAX_SPANS;
  const includeCoords = Boolean(opts.includeCoords);

  const pois = Array.isArray(doc.pois) ? doc.pois : [];

  // If no explicit >0 fromMile was sent and valid GPS coords were supplied, snap starting mile
  // to the closest stop along the route when the rider is within 25 miles of the course.
  if (
    fromMile <= 0 &&
    typeof opts.lat === "number" &&
    typeof opts.lon === "number" &&
    Number.isFinite(opts.lat) &&
    Number.isFinite(opts.lon)
  ) {
    let bestDist = Infinity;
    let bestMile = 0;
    for (const p of pois) {
      if (
        typeof p.lat === "number" &&
        typeof p.lon === "number" &&
        typeof p.routeMile === "number" &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lon) &&
        Number.isFinite(p.routeMile)
      ) {
        const d = haversineMiles(opts.lat, opts.lon, p.lat, p.lon);
        if (d < bestDist) {
          bestDist = d;
          bestMile = p.routeMile;
        }
      }
    }
    if (bestDist <= GPS_SNAP_MAX_MILES && bestMile > 0.5) {
      fromMile = bestMile - 0.5;
    }
  }

  let lastMile: number;
  if (typeof opts.lastMile === "number" && Number.isFinite(opts.lastMile) && opts.lastMile >= 0) {
    lastMile = opts.lastMile;
  } else {
    let maxMile = 0;
    for (const p of pois) {
      if (typeof p.routeMile === "number" && Number.isFinite(p.routeMile) && p.routeMile > maxMile) {
        maxMile = p.routeMile;
      }
    }
    lastMile = maxMile;
  }

  const lines: string[] = [`v1|${routeId}|${version}|${lastMile.toFixed(1)}`];

  const eligible = pois
    .filter((p) => {
      const code = categoryCode(p.category);
      if (!code || !categories.has(code)) return false;
      if (typeof p.routeMile !== "number" || !Number.isFinite(p.routeMile)) return false;
      return p.routeMile >= fromMile;
    })
    .sort((a, b) => a.routeMile - b.routeMile || (a.id ?? "").localeCompare(b.id ?? ""));

  for (const p of eligible.slice(0, limit)) {
    const code = categoryCode(p.category)!;
    const mile = p.routeMile.toFixed(1);
    const detourM = Math.max(0, Math.round(typeof p.detourM === "number" && Number.isFinite(p.detourM) ? p.detourM : 0));
    const name = sanitizeName(typeof p.name === "string" ? p.name : "");
    const spans = formatSpans(p.open, doc.hoursWindow, nowMin, maxSpans);
    if (
      includeCoords &&
      typeof p.lat === "number" &&
      typeof p.lon === "number" &&
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lon)
    ) {
      lines.push(`${code}|${mile}|${detourM}|${name}|${spans}|${p.lat.toFixed(4)}|${p.lon.toFixed(4)}`);
    } else {
      lines.push(`${code}|${mile}|${detourM}|${name}|${spans}`);
    }
  }

  return lines.join("\n");
}
