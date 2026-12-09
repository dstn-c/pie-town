// Export: validate route data against docs/PLAN.md §6 and prepare the files
// the extension downloads (route file + `latest.json` manifest). Pure functions
// apart from hashing and gzip size measurement.
//
// Delivery contract with the extension: docs/route-delivery.md. If you change
// a constant or rule here, change that document (and the Kotlin side) too.

import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { Category, HoursSource, RouteData } from "./schema.ts";

/** Provisional Android applicationId of the extension; sideload scripts take an override. */
export const DEFAULT_PACKAGE = "io.github.dstnc.pietown";
/** Subdirectory of the extension's app-specific external files dir (`getExternalFilesDir("routes")`). */
export const DEVICE_ROUTES_SUBDIR = "routes";

export const ROUTE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
/** `<routeId>.v<version>.json` */
export const DEVICE_FILE_RE = /^([a-z0-9][a-z0-9-]*)\.v([1-9][0-9]{0,8})\.json$/;

const CATEGORIES: ReadonlySet<Category> = new Set(["food", "water", "lodging", "bike"]);
const HOURS_SOURCES: ReadonlySet<HoursSource> = new Set(["osm", "phone_call", "rider_report", "community_sheet"]);
const TOP_KEYS = ["routeId", "version", "generatedAt", "timezoneStrategy", "hoursWindow", "updateUrl", "pois"];
/** Written only by some runs (hours spans with --race-start); never required. */
const OPTIONAL_POI_KEYS = ["open", "openUnknown"];
const POI_KEYS = [
  "id", "name", "category", "lat", "lon", "routeMile", "detourM", "tz",
  "hours", "hoursSource", "hoursVerifiedAt", "notes", "lastStatus",
];
const GENERATED_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Stop listing errors after this many; a broken file usually repeats one mistake. */
const MAX_ERRORS = 50;

export function deviceRoutesDir(pkg: string = DEFAULT_PACKAGE): string {
  return `/sdcard/Android/data/${pkg}/files/${DEVICE_ROUTES_SUBDIR}`;
}

export function deviceFileName(routeId: string, version: number): string {
  if (!ROUTE_ID_RE.test(routeId)) throw new Error(`invalid routeId "${routeId}"`);
  if (!Number.isInteger(version) || version < 1) throw new Error(`invalid version ${version}`);
  return `${routeId}.v${version}.json`;
}

export function parseDeviceFileName(name: string): { routeId: string; version: number } | null {
  const m = DEVICE_FILE_RE.exec(name);
  return m ? { routeId: m[1], version: Number(m[2]) } : null;
}

export interface Validation {
  /** The file must not be shipped. */
  errors: string[];
  /** Shipped, but worth a look (e.g. keys not in §6). */
  warnings: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStrOrNull = (v: unknown) => v === null || typeof v === "string";

function isRealDate(s: string): boolean {
  const d = new Date(`${s.slice(0, 10)}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s.slice(0, 10);
}

/** Checks everything the extension relies on: §6 fields and types, POIs sorted by routeMile, unique ids. */
export function validateRouteData(data: unknown): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const err = (m: string) => {
    if (errors.length < MAX_ERRORS) errors.push(m);
    else if (errors.length === MAX_ERRORS) errors.push("… more errors omitted");
  };

  if (!isObj(data)) return { errors: ["root: expected an object"], warnings };

  for (const k of Object.keys(data)) if (!TOP_KEYS.includes(k)) warnings.push(`root: unknown key "${k}" (not in PLAN.md §6)`);
  if ("updateUrl" in data && (typeof data.updateUrl !== "string" || !/^https:\/\/\S+\/latest\.json$/.test(data.updateUrl)))
    errors.push("root: updateUrl must be an https URL ending in /latest.json");
  if (typeof data.routeId !== "string" || !ROUTE_ID_RE.test(data.routeId))
    err(`routeId: expected lowercase letters, digits and dashes, got ${JSON.stringify(data.routeId)}`);
  if (!Number.isInteger(data.version) || (data.version as number) < 1)
    err(`version: expected a positive integer, got ${JSON.stringify(data.version)}`);
  if (typeof data.generatedAt !== "string" || !GENERATED_AT_RE.test(data.generatedAt) || !isRealDate(data.generatedAt))
    err(`generatedAt: expected UTC ISO 8601 like 2027-05-20T00:00:00Z, got ${JSON.stringify(data.generatedAt)}`);
  if (data.timezoneStrategy !== "per-poi")
    err(`timezoneStrategy: expected "per-poi", got ${JSON.stringify(data.timezoneStrategy)}`);
  if (!Array.isArray(data.pois)) {
    err("pois: expected an array");
    return { errors, warnings };
  }

  const seen = new Set<string>();
  const unknownPoiKeys = new Set<string>();
  let prevMile = -Infinity;
  data.pois.forEach((p: unknown, i: number) => {
    const at = `pois[${i}]`;
    if (!isObj(p)) return err(`${at}: expected an object`);
    const label = typeof p.id === "string" ? `${at} (${p.id})` : at;

    for (const k of Object.keys(p)) if (!POI_KEYS.includes(k) && !OPTIONAL_POI_KEYS.includes(k)) unknownPoiKeys.add(k);
    for (const k of POI_KEYS) if (!(k in p)) err(`${label}: missing "${k}" (use null for unknown values)`);

    if (typeof p.id !== "string" || p.id === "") err(`${at}: id must be a non-empty string`);
    else if (seen.has(p.id)) err(`${label}: duplicate id`);
    else seen.add(p.id);
    if (typeof p.name !== "string") err(`${label}: name must be a string`);
    if (!CATEGORIES.has(p.category as Category)) err(`${label}: unknown category ${JSON.stringify(p.category)}`);
    if (!isNum(p.lat) || p.lat < -90 || p.lat > 90) err(`${label}: lat out of range`);
    if (!isNum(p.lon) || p.lon < -180 || p.lon > 180) err(`${label}: lon out of range`);
    if (!isNum(p.routeMile) || p.routeMile < 0) err(`${label}: routeMile must be a number ≥ 0`);
    else {
      if (p.routeMile < prevMile) err(`${label}: not sorted by routeMile (${p.routeMile} after ${prevMile})`);
      prevMile = p.routeMile;
    }
    if (!isNum(p.detourM) || p.detourM < 0) err(`${label}: detourM must be a number ≥ 0`);
    if (typeof p.tz !== "string" || p.tz === "") err(`${label}: tz must be an IANA zone name`);
    if (!isStrOrNull(p.hours)) err(`${label}: hours must be a string or null`);
    if (p.hoursSource !== null && !HOURS_SOURCES.has(p.hoursSource as HoursSource))
      err(`${label}: unknown hoursSource ${JSON.stringify(p.hoursSource)}`);
    if (p.hoursVerifiedAt !== null && (typeof p.hoursVerifiedAt !== "string" || !DATE_RE.test(p.hoursVerifiedAt) || !isRealDate(p.hoursVerifiedAt)))
      err(`${label}: hoursVerifiedAt must be YYYY-MM-DD or null`);
    if (!isStrOrNull(p.notes)) err(`${label}: notes must be a string or null`);
    if (p.lastStatus !== null) err(`${label}: lastStatus must be null in v0`);
    if (p.hours === null && p.hoursSource !== null && p.hoursSource !== undefined)
      warnings.push(`${label}: hoursSource "${p.hoursSource}" without hours`);
  });
  for (const k of unknownPoiKeys) warnings.push(`pois: unknown key "${k}" (not in PLAN.md §6)`);
  return { errors, warnings };
}

export class RouteDataError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`route data is invalid:\n  ${errors.join("\n  ")}`);
    this.name = "RouteDataError";
    this.errors = errors;
  }
}

/** Throws RouteDataError if the data must not be shipped. */
export function assertValidRouteData(data: unknown): asserts data is RouteData {
  const { errors } = validateRouteData(data);
  if (errors.length) throw new RouteDataError(errors);
}

/** Pretty (2-space, for humans and diffs) or compact (for the device). Always ends with a newline. */
export function serializeRouteData(data: RouteData, opts: { compact?: boolean } = {}): string {
  return (opts.compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)) + "\n";
}

export interface ExportResult {
  /** Name the extension looks for: `<routeId>.v<version>.json`. */
  fileName: string;
  text: string;
  bytes: number;
  /** Lowercase hex SHA-256 of `text` as UTF-8 (what the extension checks after download). */
  sha256: string;
  /** Size on the wire if the host gzips it. */
  gzipBytes: number;
  warnings: string[];
}

/** Validates and serializes; throws RouteDataError on invalid data. */
export function prepareExport(data: unknown, opts: { compact?: boolean } = {}): ExportResult {
  const { errors, warnings } = validateRouteData(data);
  if (errors.length) throw new RouteDataError(errors);
  const rd = data as RouteData;
  const text = serializeRouteData(rd, opts);
  const buf = Buffer.from(text, "utf8");
  return {
    fileName: deviceFileName(rd.routeId, rd.version),
    text,
    bytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex"),
    gzipBytes: gzipSync(buf, { level: 9 }).length,
    warnings,
  };
}

export interface DeviceCandidate {
  fileName: string;
  /** Parsed file contents, or undefined if the file could not be read / parsed as JSON. */
  data: unknown;
}

/**
 * Reference implementation of how the extension chooses which file to use for
 * a route (docs/route-delivery.md, "Choosing a file"). Kotlin mirrors this.
 * Returns the chosen candidate, or null if no valid file exists for routeId.
 */
export function pickNewest(candidates: DeviceCandidate[], routeId: string): DeviceCandidate | null {
  let best: { c: DeviceCandidate; version: number } | null = null;
  for (const c of candidates) {
    const name = parseDeviceFileName(c.fileName);
    if (!name || name.routeId !== routeId) continue;
    if (validateRouteData(c.data).errors.length) continue;
    const d = c.data as RouteData;
    // The file's contents are authoritative; a renamed file must still agree with its name.
    if (d.routeId !== routeId || d.version !== name.version) continue;
    // Names are unique per version, so versions never tie.
    if (!best || d.version > best.version) best = { c, version: d.version };
  }
  return best?.c ?? null;
}

// ---------------------------------------------------------------------------
// Hosting layout (docs/route-delivery.md, "Hosting"):
//   <base>/<routeId>/latest.json          small manifest, not cached
//   <base>/<routeId>/<routeId>.v<N>.json  immutable route file
// ---------------------------------------------------------------------------

export const MANIFEST_NAME = "latest.json";

export interface LatestManifest {
  routeId: string;
  version: number;
  generatedAt: string;
  /** Route file name, relative to the manifest URL. Always `<routeId>.v<version>.json`. */
  file: string;
  /** Size in bytes of the decoded (uncompressed) file. */
  bytes: number;
  sha256: string;
}

const MANIFEST_KEYS = ["routeId", "version", "generatedAt", "file", "bytes", "sha256"];

export function buildLatestManifest(data: RouteData, exp: ExportResult): LatestManifest {
  return {
    routeId: data.routeId,
    version: data.version,
    generatedAt: data.generatedAt,
    file: exp.fileName,
    bytes: exp.bytes,
    sha256: exp.sha256,
  };
}

/** Errors in a downloaded `latest.json`; the extension ignores the manifest if any. Unknown keys are allowed. */
export function validateLatestManifest(m: unknown): string[] {
  if (!isObj(m)) return ["manifest: expected an object"];
  const errors: string[] = [];
  for (const k of MANIFEST_KEYS) if (!(k in m)) errors.push(`manifest: missing "${k}"`);
  if (errors.length) return errors;
  if (typeof m.routeId !== "string" || !ROUTE_ID_RE.test(m.routeId)) errors.push("manifest: bad routeId");
  if (!Number.isInteger(m.version) || (m.version as number) < 1) errors.push("manifest: bad version");
  if (typeof m.generatedAt !== "string" || !GENERATED_AT_RE.test(m.generatedAt)) errors.push("manifest: bad generatedAt");
  const name = typeof m.file === "string" ? parseDeviceFileName(m.file) : null;
  if (!name || name.routeId !== m.routeId || name.version !== m.version)
    errors.push("manifest: file must be <routeId>.v<version>.json for the same routeId and version");
  if (!Number.isInteger(m.bytes) || (m.bytes as number) <= 0) errors.push("manifest: bad bytes");
  if (typeof m.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(m.sha256)) errors.push("manifest: bad sha256");
  return errors;
}

/** Paths relative to the site root for one route's published files. */
export function publishPaths(routeId: string, fileName: string): { manifest: string; file: string } {
  return { manifest: `${routeId}/${MANIFEST_NAME}`, file: `${routeId}/${fileName}` };
}

/**
 * Cloudflare Pages `_headers` for the site root. Versioned route files are
 * immutable (a version number is never reused); `latest.json` is revalidated
 * on every request. Pages allows one `*` per pattern, so the broad rule comes
 * first and the manifest rule detaches and replaces its Cache-Control.
 * Content-Type comes from the `.json` extension, and the CDN compresses JSON
 * for clients that send Accept-Encoding.
 */
export function pagesHeaders(): string {
  return [
    "/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
    "/*/latest.json",
    "  ! Cache-Control",
    "  Cache-Control: no-cache",
    "",
  ].join("\n");
}
