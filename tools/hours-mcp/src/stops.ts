import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TileRecord = [
  string,
  number,
  number,
  number,
  Record<string, string>,
  number,
  string,
];

export interface StopCandidate {
  stopId: string;
  name: string;
  lat: number;
  lon: number;
  tz: string;
  website: string;
  websiteRaw: string;
  phone: string | null;
  existingHours: string | null;
  category: string | null;
  sourceFile: string;
}

export interface FindStopsOptions {
  tilesDir?: string;
  routeJsonPath?: string;
  limit?: number;
  offset?: number;
  includeExistingHours?: boolean;
}

export interface FindStopsResult {
  totalMatched: number;
  returned: number;
  offset: number;
  limit: number;
  stops: StopCandidate[];
}

const OSM_TYPES: Record<string, string> = {
  n: "node",
  w: "way",
  r: "relation",
};

const TILE_DEG = 0.25;

export function defaultTilesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const primary = resolve(here, "../../../server/.tiles/v2");
  const legacy = resolve(here, "../../../server/public/tiles/v2");
  return existsSync(primary) || !existsSync(legacy) ? primary : legacy;
}

function normalizeWebsiteUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
    if (!candidate.includes(".") || /\s/.test(candidate)) return null;
    candidate = `https://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function inferCategory(tags: Record<string, string>): string | null {
  if (tags.shop === "bicycle") return "bike";
  if (
    tags.amenity === "drinking_water" ||
    tags.amenity === "water_point" ||
    tags.natural === "spring"
  ) {
    return "water";
  }
  if (tags.tourism) return "lodging";
  if (tags.amenity || tags.shop) return "food";
  return null;
}

function fromTileRecord(rec: TileRecord, sourceFile: string): StopCandidate | null {
  if (!Array.isArray(rec) || rec.length < 7) return null;
  const [typeChar, id, lat, lon, tags, , tz] = rec;
  const osmType = OSM_TYPES[typeChar];
  if (!osmType || typeof id !== "number" || !tags || typeof tags !== "object") {
    return null;
  }
  const websiteRaw = (tags.website ?? tags["contact:website"] ?? "").trim();
  const website = normalizeWebsiteUrl(websiteRaw);
  if (!website) return null;

  const existingHours = tags.opening_hours?.trim() || null;
  const phone = (tags.phone ?? tags["contact:phone"])?.trim() || null;
  const name = (tags.name ?? tags.brand)?.trim() || "(unnamed)";

  return {
    stopId: `osm:${osmType}/${id}`,
    name,
    lat,
    lon,
    tz: tz || "UTC",
    website,
    websiteRaw,
    phone,
    existingHours,
    category: inferCategory(tags),
    sourceFile,
  };
}

function scanTileFiles(tilesDir: string): StopCandidate[] {
  if (!existsSync(tilesDir)) {
    throw new Error(`Tiles directory does not exist: ${tilesDir}`);
  }
  const entries = readdirSync(tilesDir, { withFileTypes: true })
    .filter(
      (e) =>
        e.isFile() &&
        e.name.endsWith(".json") &&
        e.name !== "index.json",
    )
    .map((e) => e.name)
    .sort();

  const out: StopCandidate[] = [];
  for (const name of entries) {
    const filePath = join(tilesDir, name);
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) continue;
    for (const rec of raw) {
      const stop = fromTileRecord(rec as TileRecord, name);
      if (stop) out.push(stop);
    }
  }
  return out;
}

interface RoutePoiLike {
  id: string;
  name?: string;
  category?: string;
  lat: number;
  lon: number;
  tz?: string;
  hours?: string | null;
  website?: string;
  "contact:website"?: string;
  phone?: string;
  tags?: Record<string, string>;
}

function lookupTileMeta(
  tilesDir: string,
  lat: number,
  lon: number,
  baseOsmId: string,
  cache: Map<string, Map<string, { website: string; websiteRaw: string; phone: string | null }>>,
): { website: string; websiteRaw: string; phone: string | null } | null {
  const cell = `${Math.floor(lat / TILE_DEG)}_${Math.floor(lon / TILE_DEG)}.json`;
  let cellMap = cache.get(cell);
  if (!cellMap) {
    cellMap = new Map();
    const cellPath = join(tilesDir, cell);
    if (existsSync(cellPath)) {
      try {
        const raw = JSON.parse(readFileSync(cellPath, "utf8")) as unknown;
        if (Array.isArray(raw)) {
          for (const rec of raw as TileRecord[]) {
            const parsed = fromTileRecord(rec, cell);
            if (parsed) {
              cellMap.set(parsed.stopId, {
                website: parsed.website,
                websiteRaw: parsed.websiteRaw,
                phone: parsed.phone,
              });
            }
          }
        }
      } catch {
        // ignore unreadable cell
      }
    }
    cache.set(cell, cellMap);
  }
  return cellMap.get(baseOsmId) ?? null;
}

function scanRouteJson(routeJsonPath: string, tilesDir?: string): StopCandidate[] {
  if (!existsSync(routeJsonPath)) {
    throw new Error(`Route JSON file does not exist: ${routeJsonPath}`);
  }
  const parsed = JSON.parse(readFileSync(routeJsonPath, "utf8")) as
    | TileRecord[]
    | { pois?: RoutePoiLike[] };

  if (Array.isArray(parsed)) {
    const out: StopCandidate[] = [];
    for (const rec of parsed) {
      const stop = fromTileRecord(rec, routeJsonPath);
      if (stop) out.push(stop);
    }
    return out;
  }

  const pois = Array.isArray(parsed?.pois) ? parsed.pois : [];
  const effectiveTilesDir =
    tilesDir && existsSync(tilesDir)
      ? tilesDir
      : existsSync(defaultTilesDir())
        ? defaultTilesDir()
        : undefined;
  const tileCache = new Map<
    string,
    Map<string, { website: string; websiteRaw: string; phone: string | null }>
  >();

  const seen = new Set<string>();
  const out: StopCandidate[] = [];
  for (const poi of pois) {
    if (!poi || typeof poi.id !== "string") continue;
    const stopId = poi.id.replace(/#p\d+$/, "");
    if (seen.has(stopId)) continue;
    seen.add(stopId);

    const directRaw = (
      poi.website ??
      poi["contact:website"] ??
      poi.tags?.website ??
      poi.tags?.["contact:website"] ??
      ""
    ).trim();
    let website = normalizeWebsiteUrl(directRaw);
    let websiteRaw = directRaw;
    let phone = (poi.phone ?? poi.tags?.phone ?? poi.tags?.["contact:phone"])?.trim() || null;

    if (!website && effectiveTilesDir && stopId.startsWith("osm:")) {
      const baseOsmId = stopId.replace(/#.*$/, "");
      const meta = lookupTileMeta(effectiveTilesDir, poi.lat, poi.lon, baseOsmId, tileCache);
      if (meta) {
        website = meta.website;
        websiteRaw = meta.websiteRaw;
        phone = phone ?? meta.phone;
      }
    }

    if (!website) continue;
    out.push({
      stopId,
      name: poi.name?.trim() || "(unnamed)",
      lat: poi.lat,
      lon: poi.lon,
      tz: poi.tz || "UTC",
      website,
      websiteRaw,
      phone,
      existingHours: poi.hours?.trim() || null,
      category: poi.category ?? null,
      sourceFile: routeJsonPath,
    });
  }

  return out;
}

/**
 * Scans `/server/.tiles/v2/*.json` or a route JSON for stops missing `hours`
 * that have a `website` or `contact:website` tag.
 */
export function findStopsMissingHours(options: FindStopsOptions = {}): FindStopsResult {
  const limit = Math.max(1, Math.min(1000, Math.trunc(options.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const includeExisting = options.includeExistingHours === true;

  const all = options.routeJsonPath
    ? scanRouteJson(options.routeJsonPath, options.tilesDir)
    : scanTileFiles(options.tilesDir ?? defaultTilesDir());

  const filtered = all
    .filter((s) => includeExisting || !s.existingHours)
    .sort((a, b) => a.stopId.localeCompare(b.stopId));

  const stops = filtered.slice(offset, offset + limit);
  return {
    totalMatched: filtered.length,
    returned: stops.length,
    offset,
    limit,
    stops,
  };
}
