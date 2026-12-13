// Enriched GPX 1.1 waypoint exporter for COROS DURA, Wahoo, Garmin Up Ahead, and any GPS head unit.
// Pure TypeScript, zero external dependencies.

export type GpxCategoryCode = "F" | "W" | "L" | "B";
export type GpxCategory = "food" | "water" | "lodging" | "bike";

export interface GpxPoi {
  id?: string;
  name: string;
  category: string;
  lat: number;
  lon: number;
  routeMile?: number | null;
  route_mile?: number | null;
  detourM?: number | null;
  detour_m?: number | null;
  hours?: string | null;
  hoursVerifiedAt?: string | null;
  hours_verified_at?: string | null;
  notes?: string | null;
  phone?: string | null;
  closed?: boolean | number | null;
}

export interface BuildRouteGpxOptions {
  name: string;
  routeId: string;
  track?: ReadonlyArray<readonly [number, number]> | null;
  pois: ReadonlyArray<GpxPoi>;
  maxWaypoints?: number;
  categories?: ReadonlySet<string>;
}

export interface InjectWaypointsOptions {
  maxWaypoints?: number;
  categories?: ReadonlySet<string>;
}

export const DEFAULT_MAX_WAYPOINTS = 180;
export const MAX_WAYPOINTS = 200;
export const MAX_WAYPOINT_NAME_LEN = 28;
export const MAX_COMPACT_HOURS_LEN = 14;
export const ROUTE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const ALL_GPX_CATEGORIES: ReadonlySet<GpxCategoryCode> = new Set(["F", "W", "L", "B"]);

const PASS_SUFFIX_RE = /#p\d+$/;
const ILLEGAL_XML_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g;
const WATER_HINT_RE = /\b(water|spring|tap|fountain|spigot|well)\b/i;
const BIKE_HINT_RE = /\b(bike|bicycle|cycle|cyclery|velo)\b/i;

const CATEGORY_TO_CODE: Record<string, GpxCategoryCode> = {
  food: "F",
  water: "W",
  lodging: "L",
  bike: "B",
};

const SYM_MAP: Record<string, string> = {
  food: "Food",
  water: "Water Source",
  lodging: "Lodging",
  bike: "Bike Shop",
};

const DEFAULT_NAMES: Record<string, string> = {
  food: "Food",
  water: "Water",
  lodging: "Lodging",
  bike: "Bike Shop",
};

/**
 * Strict XML 1.0 escaping (`&`, `<`, `>`, `"`, `'`) with illegal XML 1.0 control chars stripped.
 */
export function xmlEsc(s: string): string {
  return String(s ?? "")
    .replace(ILLEGAL_XML_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmt12h(hour: number, minute: number): string {
  const h = ((hour % 24) + 24) % 24;
  const suffix = h < 12 ? "a" : "p";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return minute === 0 ? `${h12}${suffix}` : `${h12}:${String(minute).padStart(2, "0")}${suffix}`;
}

function compactSingleRule(rule: string): string {
  let s = rule.trim().replace(/\s+/g, " ");
  if (!s) return "";
  if (/^24\/7$/i.test(s)) return "24/7";
  if (/^(?:(?:Mo-Su|Su-Sa)(?:\s*,\s*PH)?|PH\s*,\s*(?:Mo-Su|Su-Sa))?\s*0?0:00\s*-\s*24:00$/i.test(s)) {
    return "24/7";
  }
  if (/^(?:off|closed)$/i.test(s)) return "closed";

  // Drop redundant every-day prefixes so daily hours render as `5a-11p`.
  s = s.replace(/^(?:(?:Mo-Su|Su-Sa)(?:\s*,\s*PH)?|PH\s*,\s*(?:Mo-Su|Su-Sa))\s+/i, "");

  // Compact HH:MM-HH:MM spans into 12-hour short form (`5a-11p`, `7:30a-1:30p`, `12a`, `12p`).
  s = s.replace(/\b(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\b/g, (m, h1s, m1s, h2s, m2s) => {
    const h1 = Number(h1s);
    const m1 = Number(m1s);
    const h2 = Number(h2s);
    const m2 = Number(m2s);
    if (h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59) return m;
    if (h1 === 0 && m1 === 0 && h2 === 24 && m2 === 0) return "24h";
    return `${fmt12h(h1, m1)}-${fmt12h(h2, m2)}`;
  });

  // Compact open-ended HH:MM+ spans.
  s = s.replace(/\b(\d{1,2}):(\d{2})\+/g, (m, hs, ms) => {
    const h = Number(hs);
    const min = Number(ms);
    if (h > 24 || min > 59) return m;
    return `${fmt12h(h, min)}+`;
  });

  if (s === "24h") return "24/7";

  return s.replace(/\s*,\s*/g, ",").replace(/\s+/g, " ").trim();
}

/**
 * Turn common OSM `opening_hours` strings into ultra-short (<= 14 char) head-unit labels:
 * - `24/7` -> `24/7`
 * - `Mo-Su 05:00-23:00` / `07:00-21:00` -> `5a-11p` / `7a-9p`
 * - `07:30-13:30` -> `7:30a-1:30p`
 * - Multi-rule strings -> compact first open rule, or `var hrs` if > 14 chars
 */
export function formatCompactHours(hours: string | null | undefined): string {
  if (!hours || typeof hours !== "string") return "";
  const cleaned = hours.replace(ILLEGAL_XML_RE, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (/^24\/7$/i.test(cleaned)) return "24/7";

  const parts = cleaned
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";

  const primary = parts.length === 1
    ? parts[0]
    : (parts.find((p) => !/\b(?:off|closed)\b/i.test(p)) ?? parts[0]);

  const compact = compactSingleRule(primary);
  if (!compact) return "";
  return compact.length <= MAX_COMPACT_HOURS_LEN ? compact : "var hrs";
}

/**
 * Format a compact <= 28-character waypoint label for head units (COROS DURA / Wahoo / Garmin).
 */
export function formatWaypointName(name: string, category: string, hours?: string | null): string {
  const cleanName = String(name ?? "")
    .replace(ILLEGAL_XML_RE, "")
    .replace(/\s+/g, " ")
    .trim() || DEFAULT_NAMES[category] || "Stop";

  const compactHrs = formatCompactHours(hours);
  const needWaterTag = category === "water" && !WATER_HINT_RE.test(cleanName);
  const needBikeTag = category === "bike" && !BIKE_HINT_RE.test(cleanName);

  let suffix = "";
  if (compactHrs) {
    if (needWaterTag && ` (W ${compactHrs})`.length <= MAX_WAYPOINT_NAME_LEN - 8) {
      suffix = ` (W ${compactHrs})`;
    } else if (needBikeTag && ` (Bike ${compactHrs})`.length <= MAX_WAYPOINT_NAME_LEN - 8) {
      suffix = ` (Bike ${compactHrs})`;
    } else {
      suffix = ` (${compactHrs})`;
    }
  } else if (needWaterTag) {
    suffix = " (W)";
  } else if (needBikeTag) {
    suffix = " (Bike)";
  }

  if (!suffix) {
    return cleanName.slice(0, MAX_WAYPOINT_NAME_LEN).trimEnd();
  }

  const maxBase = MAX_WAYPOINT_NAME_LEN - suffix.length;
  if (cleanName.length <= maxBase) {
    return `${cleanName}${suffix}`;
  }
  const sliced = cleanName.slice(0, Math.max(1, maxBase));
  const trimmed = sliced.replace(/[\s\-–—,:;]+$/, "");
  return `${trimmed || sliced}${suffix}`;
}

/**
 * Standard GPX `<sym>` name for a Pie Town stop category.
 */
export function waypointSym(category: string): string {
  return SYM_MAP[category] ?? "Waypoint";
}

function poiRouteMile(p: GpxPoi): number | null {
  const raw = typeof p.routeMile === "number" ? p.routeMile : p.route_mile;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

function poiDetourM(p: GpxPoi): number | null {
  const raw = typeof p.detourM === "number" ? p.detourM : p.detour_m;
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, raw) : null;
}

function poiVerifiedAt(p: GpxPoi): string | null {
  const raw = p.hoursVerifiedAt ?? p.hours_verified_at;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function poiBaseId(p: GpxPoi): string {
  if (typeof p.id === "string" && p.id.trim()) {
    return p.id.trim().replace(PASS_SUFFIX_RE, "");
  }
  return `${p.category}:${p.lat.toFixed(6)},${p.lon.toFixed(6)}:${p.name}`;
}

function categoryAllowed(category: string, categories?: ReadonlySet<string>): boolean {
  const code = CATEGORY_TO_CODE[category];
  if (!code) return false;
  if (!categories) return true;
  return categories.has(code) || categories.has(category);
}

function waypointPriority(p: GpxPoi): number {
  const hasHours = Boolean(typeof p.hours === "string" && p.hours.trim());
  const verified = Boolean(poiVerifiedAt(p));
  if (p.category === "food" || p.category === "water") {
    if (hasHours && verified) return 0;
    if (hasHours) return 1;
    return 2;
  }
  if (p.category === "bike") {
    if (hasHours && verified) return 3;
    if (hasHours) return 4;
    return 5;
  }
  if (p.category === "lodging") {
    if (hasHours && verified) return 6;
    if (hasHours) return 7;
    return 8;
  }
  return 9;
}

/**
 * Select up to `max` (default 180, clamped 1..200) waypoints for GPX export:
 * - Excludes closed stops and stops with invalid coordinates
 * - Deduplicates repeat `#p2`/`#p3` passes by base stop id (keeping first pass by route mile)
 * - When over `max`, prioritizes food & water with verified/known hours, then other food/water,
 *   then bike, then lodging
 * - Preserves route-mile order in final output
 */
export function selectWaypoints<T extends GpxPoi>(
  pois: ReadonlyArray<T>,
  max = DEFAULT_MAX_WAYPOINTS,
  categories?: ReadonlySet<string>,
): T[] {
  const limit = typeof max === "number" && Number.isFinite(max)
    ? Math.max(1, Math.min(MAX_WAYPOINTS, Math.floor(max)))
    : DEFAULT_MAX_WAYPOINTS;

  const eligible = pois
    .filter((p) => {
      if (!p || p.closed) return false;
      if (typeof p.lat !== "number" || typeof p.lon !== "number") return false;
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return false;
      return categoryAllowed(p.category, categories);
    })
    .sort((a, b) => {
      const ma = poiRouteMile(a) ?? Number.POSITIVE_INFINITY;
      const mb = poiRouteMile(b) ?? Number.POSITIVE_INFINITY;
      return ma - mb || poiBaseId(a).localeCompare(poiBaseId(b));
    });

  // Keep the first pass along the route for each physical stop.
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const p of eligible) {
    const key = poiBaseId(p);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(p);
  }

  if (deduped.length <= limit) return deduped;

  const prioritized = [...deduped]
    .sort((a, b) => {
      const pa = waypointPriority(a);
      const pb = waypointPriority(b);
      if (pa !== pb) return pa - pb;
      const da = poiDetourM(a) ?? Number.POSITIVE_INFINITY;
      const db = poiDetourM(b) ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      const ma = poiRouteMile(a) ?? Number.POSITIVE_INFINITY;
      const mb = poiRouteMile(b) ?? Number.POSITIVE_INFINITY;
      return ma - mb || poiBaseId(a).localeCompare(poiBaseId(b));
    })
    .slice(0, limit);

  return prioritized.sort((a, b) => {
    const ma = poiRouteMile(a) ?? Number.POSITIVE_INFINITY;
    const mb = poiRouteMile(b) ?? Number.POSITIVE_INFINITY;
    return ma - mb || poiBaseId(a).localeCompare(poiBaseId(b));
  });
}

export function formatWaypointDesc(p: GpxPoi, formattedName?: string): string {
  const parts: string[] = [];
  const rawName = String(p.name ?? "").replace(ILLEGAL_XML_RE, "").replace(/\s+/g, " ").trim();
  if (rawName && formattedName && !formattedName.startsWith(rawName)) {
    parts.push(rawName);
  }
  const mile = poiRouteMile(p);
  if (mile !== null) parts.push(`mi ${mile.toFixed(1)}`);
  const detour = poiDetourM(p);
  if (detour !== null) {
    parts.push(detour > 0 ? `${Math.round(detour)}m detour` : "on route");
  }
  const hours = typeof p.hours === "string" && p.hours.trim() ? p.hours.trim() : null;
  const verifiedAt = poiVerifiedAt(p);
  if (hours) {
    parts.push(`Hours: ${hours}${verifiedAt ? ` (verified ${verifiedAt})` : ""}`);
  } else if (verifiedAt) {
    parts.push(`Verified: ${verifiedAt}`);
  }
  const phone = typeof p.phone === "string" && p.phone.trim() ? p.phone.trim() : null;
  if (phone) parts.push(`Tel: ${phone}`);
  const notes = typeof p.notes === "string" && p.notes.trim() ? p.notes.trim() : null;
  if (notes) parts.push(notes);
  return parts.join(" · ");
}

export function formatWaypointXml(p: GpxPoi): string {
  const wptName = formatWaypointName(p.name, p.category, p.hours);
  const wptDesc = formatWaypointDesc(p, wptName);
  const lines = [
    `  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">`,
    `    <name>${xmlEsc(wptName)}</name>`,
  ];
  if (wptDesc) {
    lines.push(`    <desc>${xmlEsc(wptDesc)}</desc>`);
  }
  lines.push(
    `    <sym>${xmlEsc(waypointSym(p.category))}</sym>`,
    `    <type>${xmlEsc(p.category)}</type>`,
    `  </wpt>`,
  );
  return lines.join("\n");
}

/**
 * Build a valid GPX 1.1 document containing `<metadata>`, `<wpt>` resupply stops, and an optional
 * `<trk>` when `track` is non-empty.
 */
export function buildRouteGpx(opts: BuildRouteGpxOptions): string {
  const selected = selectWaypoints(opts.pois, opts.maxWaypoints, opts.categories);
  const routeName = String(opts.name || opts.routeId || "Pie Town Route").trim();
  const trackPts = Array.isArray(opts.track)
    ? opts.track.filter(
        (pt) =>
          Array.isArray(pt) &&
          pt.length >= 2 &&
          typeof pt[0] === "number" &&
          typeof pt[1] === "number" &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]),
      )
    : [];

  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="Pie Town (pietown.bike)" xmlns="http://www.topografix.com/GPX/1/1">`,
    `  <metadata>`,
    `    <name>${xmlEsc(routeName)}</name>`,
    `    <desc>${xmlEsc(`Pie Town resupply stops for ${routeName} (${opts.routeId}) — ${selected.length} waypoints`)}</desc>`,
    `  </metadata>`,
  ];

  for (const p of selected) {
    lines.push(formatWaypointXml(p));
  }

  if (trackPts.length > 0) {
    lines.push(`  <trk>`, `    <name>${xmlEsc(routeName)}</name>`, `    <trkseg>`);
    for (const [lat, lon] of trackPts) {
      lines.push(`      <trkpt lat="${lat.toFixed(5)}" lon="${lon.toFixed(5)}"/>`);
    }
    lines.push(`    </trkseg>`, `  </trk>`);
  }

  lines.push(`</gpx>`);
  return lines.join("\n") + "\n";
}

function findWaypointInsertIndex(gpx: string): number {
  const tokenRe = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[a-zA-Z_][\w.-]*:)?(?:rte|trk)(?=[\s>/])|<\/(?:[a-zA-Z_][\w.-]*:)?gpx\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(gpx)) !== null) {
    const tok = match[0];
    if (tok.startsWith("<!--") || tok.startsWith("<![CDATA[")) continue;
    return match.index;
  }
  return -1;
}

/**
 * Inject `<wpt>` waypoints right before `<trk` / `<rte` / `</gpx>` in an existing GPX XML string
 * without touching or re-serializing the rider's original track points.
 */
export function injectWaypointsIntoGpx(
  originalGpx: string,
  pois: ReadonlyArray<GpxPoi>,
  opts: InjectWaypointsOptions = {},
): string {
  const selected = selectWaypoints(pois, opts.maxWaypoints, opts.categories);
  if (selected.length === 0) return originalGpx;

  const idx = findWaypointInsertIndex(originalGpx);
  if (idx < 0) {
    throw new Error("Invalid GPX: missing <trk>, <rte>, or </gpx>");
  }

  let insertAt = idx;
  let lineStart = idx;
  while (lineStart > 0 && (originalGpx[lineStart - 1] === " " || originalGpx[lineStart - 1] === "\t")) {
    lineStart--;
  }
  if (lineStart === 0 || originalGpx[lineStart - 1] === "\n" || originalGpx[lineStart - 1] === "\r") {
    insertAt = lineStart;
  }

  const wptXml = selected.map((p) => formatWaypointXml(p)).join("\n");
  const before = originalGpx.slice(0, insertAt);
  const after = originalGpx.slice(insertAt);
  const prefix = before.length === 0 || before.endsWith("\n") ? "" : "\n";
  return `${before}${prefix}${wptXml}\n${after}`;
}

export function parseGpxQuery(params: URLSearchParams): {
  maxWaypoints: number;
  categories: ReadonlySet<GpxCategoryCode>;
} {
  const rawMax = params.get("max");
  const parsedMax = rawMax != null && rawMax.trim() !== "" ? Number(rawMax) : DEFAULT_MAX_WAYPOINTS;
  const maxWaypoints = Number.isFinite(parsedMax)
    ? Math.max(1, Math.min(MAX_WAYPOINTS, Math.floor(parsedMax)))
    : DEFAULT_MAX_WAYPOINTS;

  const rawCat = params.get("cat");
  let categories: ReadonlySet<GpxCategoryCode> = ALL_GPX_CATEGORIES;
  if (rawCat != null && rawCat.trim() !== "") {
    const set = new Set<GpxCategoryCode>();
    for (const ch of rawCat.toUpperCase()) {
      if (ch === "F" || ch === "W" || ch === "L" || ch === "B") set.add(ch);
    }
    categories = set;
  }

  return { maxWaypoints, categories };
}
