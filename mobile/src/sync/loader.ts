import { applyFixes } from "../core/fixes.ts";
import { toRoutePoi, type RoutePoi, type StopFix } from "../core/types.ts";
import { applyCachedPlacesOffline } from "./places.ts";
import {
  buildRoute,
  buildRouteData,
  cellsNearRoute,
  fromRecord,
  M_PER_MILE,
  nearRoute,
  parseGpx,
  SegmentIndex,
  tzFromRecords,
  type OsmElement,
  type TileRecord,
} from "../prep/index.ts";
import { fetchCatalogRoute, fetchFixes, fetchSquaresManifest, fetchTile, type CatalogEntry } from "./api.ts";
import {
  isTileFresh,
  readCachedFixes,
  readCachedManifest,
  readCachedTile,
  saveRoute,
  writeCachedFixes,
  writeCachedManifest,
  writeCachedTile,
  type StoredRoutePayload,
} from "./cache.ts";

export interface LoadProgress {
  stage: "parsing" | "manifest" | "tiles" | "matching" | "fixes" | "saving";
  done: number;
  total: number;
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `${base || "route"}-${Date.now().toString(36)}`;
}

async function getManifestOfflineFirst(): Promise<{ builtAt: string; cells: Set<string> } | null> {
  const cached = await readCachedManifest();
  const stale = !cached || Date.now() - cached.fetchedAtMs > 24 * 3600_000;
  if (!stale && cached) {
    return { builtAt: cached.builtAt, cells: new Set(cached.cells) };
  }
  try {
    const fresh = await fetchSquaresManifest();
    await writeCachedManifest(fresh.builtAt, fresh.cells);
    return fresh;
  } catch {
    return cached ? { builtAt: cached.builtAt, cells: new Set(cached.cells) } : null;
  }
}

async function matchAndSaveGpxRoute(
  routeId: string,
  routeName: string,
  route: ReturnType<typeof buildRoute>,
  corridorM: number,
  onProgress?: (p: LoadProgress) => void,
): Promise<StoredRoutePayload> {
  const cells = cellsNearRoute(route, corridorM);

  onProgress?.({ stage: "manifest", done: 0, total: 1 });
  const manifest = await getManifestOfflineFirst();
  const wantedCells = manifest ? cells.filter((c) => manifest.cells.has(c)) : cells;
  const uncoveredCells: string[] = [];

  const index = new SegmentIndex(route);
  const byKey = new Map<string, OsmElement>();
  const records: TileRecord[] = [];

  let done = 0;
  onProgress?.({ stage: "tiles", done: 0, total: wantedCells.length });
  const queue = [...wantedCells];
  const worker = async () => {
    for (let cell = queue.shift(); cell !== undefined; cell = queue.shift()) {
      let recs: TileRecord[] | null = null;
      const cached = await readCachedTile(cell);
      if (cached && isTileFresh(cached, manifest?.builtAt)) {
        recs = cached.records;
      } else {
        try {
          recs = await fetchTile(cell);
          await writeCachedTile(cell, manifest?.builtAt ?? "", recs);
        } catch {
          if (cached) recs = cached.records;
          else uncoveredCells.push(cell);
        }
      }
      if (recs) {
        for (const rec of recs) {
          const el = fromRecord(rec);
          const pos = el.center ?? { lat: el.lat!, lon: el.lon! };
          if (nearRoute(index, pos, corridorM)) {
            byKey.set(`${el.type}/${el.id}`, el);
            records.push(rec);
          }
        }
      }
      onProgress?.({ stage: "tiles", done: ++done, total: wantedCells.length });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));

  onProgress?.({ stage: "matching", done: 0, total: 1 });
  const elements = [...byKey.values()].sort((a, b) => (a.type + a.id < b.type + b.id ? -1 : 1));
  const { data, extras } = buildRouteData({
    route,
    elements,
    routeId,
    version: 1,
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    corridorM,
    tzLookup: tzFromRecords(records),
    checkHours: () => null,
  });

  let pois: RoutePoi[] = data.pois.map((p) => {
    const base = p.id.replace(/#p\d+$/, "");
    const ex = extras.get(base);
    return toRoutePoi(p, ex ? { phone: ex.phone, website: ex.website, town: ex.town } : undefined);
  });

  onProgress?.({ stage: "fixes", done: 0, total: 1 });
  let fixesSyncedAt: string | null = null;
  let fixesCount = 0;
  try {
    const fixes = await fetchFixes(cells);
    await writeCachedFixes(routeId, fixes);
    pois = applyFixes(route, pois, fixes, corridorM);
    fixesSyncedAt = new Date().toISOString();
    fixesCount = fixes.length;
  } catch {
    const cachedFixes = await readCachedFixes(routeId);
    if (cachedFixes) {
      pois = applyFixes(route, pois, cachedFixes.fixes, corridorM);
      fixesSyncedAt = cachedFixes.savedAt;
      fixesCount = cachedFixes.fixes.length;
    }
  }

  onProgress?.({ stage: "saving", done: 0, total: 1 });
  pois = (await applyCachedPlacesOffline(pois)).pois;
  const payload: StoredRoutePayload = {
    meta: {
      id: routeId,
      name: routeName,
      source: "gpx",
      lengthMi: Math.round((route.lengthM / M_PER_MILE) * 10) / 10,
      gainM: Math.round(route.gainM),
      stopCount: pois.length,
      cells: wantedCells,
      uncoveredCells,
      updatedAt: new Date().toISOString(),
      fixesSyncedAt,
      fixesCount,
      corridorM,
    },
    track: route.points.map((p) => [p.lat, p.lon, p.ele]),
    pois,
  };

  await saveRoute(payload);
  return payload;
}

export async function importGpxRoute(
  gpxText: string,
  fileName: string,
  corridorM = 1000,
  onProgress?: (p: LoadProgress) => void,
): Promise<StoredRoutePayload> {
  onProgress?.({ stage: "parsing", done: 0, total: 1 });
  const gpx = parseGpx(gpxText);
  const route = buildRoute(gpx.points);
  const routeId = slugify(gpx.name || fileName.replace(/\.gpx$/i, ""));
  const routeName = gpx.name || fileName.replace(/\.gpx$/i, "");
  return matchAndSaveGpxRoute(routeId, routeName, route, corridorM, onProgress);
}

/** Re-matches an existing saved GPX route against cached/live stop tiles using a new corridor width. */
export async function rematchRouteCorridor(
  payload: StoredRoutePayload,
  corridorM: number,
  onProgress?: (p: LoadProgress) => void,
): Promise<StoredRoutePayload> {
  if (payload.meta.source !== "gpx" || payload.track.length < 2) return payload;
  const route = buildRoute(payload.track.map(([lat, lon, ele]) => ({ lat, lon, ele })));
  return matchAndSaveGpxRoute(payload.meta.id, payload.meta.name, route, corridorM, onProgress);
}

export async function importCatalogRoute(entry: CatalogEntry): Promise<StoredRoutePayload> {
  const data = await fetchCatalogRoute(entry.updateUrl);
  const rawPois = data.pois.map((p) => toRoutePoi(p));
  const pois = (await applyCachedPlacesOffline(rawPois)).pois;
  const lastMile = pois.length ? Math.max(...pois.map((p) => p.routeMile)) : entry.lastStopMile ?? 0;

  const payload: StoredRoutePayload = {
    meta: {
      id: `cat-${entry.id}`,
      name: entry.name,
      source: "catalog",
      lengthMi: Math.round(lastMile * 10) / 10,
      gainM: 0,
      stopCount: pois.length,
      cells: [],
      uncoveredCells: [],
      updatedAt: data.generatedAt,
      fixesSyncedAt: data.generatedAt,
      fixesCount: 0,
      updateUrl: entry.updateUrl,
      version: data.version,
    },
    track: [],
    pois,
  };
  await saveRoute(payload);
  return payload;
}

export async function refreshRouteFixes(
  payload: StoredRoutePayload,
  corridorM = 1000,
): Promise<StoredRoutePayload> {
  if (payload.meta.source === "catalog" && payload.meta.updateUrl) {
    const fresh = await fetchCatalogRoute(payload.meta.updateUrl);
    const prevTownByBase = new Map<string, string>();
    for (const p of payload.pois) {
      if (p.town && !prevTownByBase.has(p.baseId)) prevTownByBase.set(p.baseId, p.town);
    }
    const mergedPois = fresh.pois.map((p) => {
      const hash = p.id.indexOf("#");
      const baseId = hash >= 0 ? p.id.slice(0, hash) : p.id;
      const town = prevTownByBase.get(baseId) ?? null;
      return toRoutePoi(p, town ? { town } : undefined);
    });
    const pois = (await applyCachedPlacesOffline(mergedPois)).pois;
    const updated: StoredRoutePayload = {
      ...payload,
      meta: {
        ...payload.meta,
        stopCount: pois.length,
        updatedAt: fresh.generatedAt,
        fixesSyncedAt: fresh.generatedAt,
        version: fresh.version,
      },
      pois,
    };
    await saveRoute(updated);
    return updated;
  }

  if (payload.track.length === 0 || payload.meta.cells.length === 0) return payload;
  const fixes: StopFix[] = await fetchFixes(payload.meta.cells);
  await writeCachedFixes(payload.meta.id, fixes);
  const route = buildRoute(payload.track.map(([lat, lon, ele]) => ({ lat, lon, ele })));
  const fixedPois = applyFixes(route, payload.pois, fixes, corridorM);
  const pois = (await applyCachedPlacesOffline(fixedPois)).pois;
  const updated: StoredRoutePayload = {
    ...payload,
    meta: {
      ...payload.meta,
      stopCount: pois.length,
      fixesSyncedAt: new Date().toISOString(),
      fixesCount: fixes.length,
    },
    pois,
  };
  await saveRoute(updated);
  return updated;
}
