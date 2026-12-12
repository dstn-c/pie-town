import { Directory, File, Paths } from "expo-file-system";
import type { PlannedStop, PositionSample, RoutePoi, StopFix } from "../core/types.ts";
import type { TileRecord } from "../prep/index.ts";
import type { ThemeMode } from "../theme/tokens.ts";

export interface SavedRouteMeta {
  id: string;
  name: string;
  source: "gpx" | "catalog";
  lengthMi: number;
  gainM: number;
  stopCount: number;
  cells: string[];
  uncoveredCells: string[];
  updatedAt: string;
  fixesSyncedAt: string | null;
  fixesCount: number;
  corridorM?: number;
  updateUrl?: string;
  version?: number;
}

export interface StoredRoutePayload {
  meta: SavedRouteMeta;
  /** Simplified or full track points `[lat, lon, ele | null]` for snapping & elevation. */
  track: Array<[number, number, number | null]>;
  pois: RoutePoi[];
}

export interface AppSettings {
  imperial: boolean;
  tightMarginMin: number;
  corridorM: number;
  defaultSpeedMps: number;
  gpsMode: "manual" | "active" | "saver";
  alertsEnabled: boolean;
  approachAlertM: number;
  themePreference: "auto" | ThemeMode;
  plannedStops: PlannedStop[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  imperial: true,
  tightMarginMin: 30,
  corridorM: 1000,
  defaultSpeedMps: 4.0,
  gpsMode: "manual",
  alertsEnabled: false,
  approachAlertM: 0,
  themePreference: "auto",
  plannedStops: [],
};

const ROOT_DIR_NAME = "pietown";
const TILES_DIR_NAME = "tiles_v2";
const ROUTES_DIR_NAME = "routes";
const TILE_TTL_MS = 7 * 24 * 3600_000;

function ensureDir(...segments: string[]): Directory {
  const dir = new Directory(Paths.document, ...segments);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

async function readJsonFile<T>(file: File): Promise<T | null> {
  if (!file.exists) return null;
  try {
    return JSON.parse(await file.text()) as T;
  } catch {
    return null;
  }
}

async function writeJsonFile(file: File, value: unknown): Promise<void> {
  if (!file.exists) {
    file.create({ intermediates: true, overwrite: true });
  }
  await file.write(JSON.stringify(value));
}

export interface CachedTile {
  builtAt: string;
  savedAtMs: number;
  records: TileRecord[];
}

export async function readCachedTile(cell: string): Promise<CachedTile | null> {
  const dir = ensureDir(ROOT_DIR_NAME, TILES_DIR_NAME);
  return readJsonFile<CachedTile>(new File(dir, `${cell}.json`));
}

export async function writeCachedTile(cell: string, builtAt: string, records: TileRecord[]): Promise<void> {
  const dir = ensureDir(ROOT_DIR_NAME, TILES_DIR_NAME);
  await writeJsonFile(new File(dir, `${cell}.json`), {
    builtAt,
    savedAtMs: Date.now(),
    records,
  } satisfies CachedTile);
}

export function isTileFresh(cached: CachedTile, remoteBuiltAt?: string): boolean {
  if (remoteBuiltAt && cached.builtAt && cached.builtAt !== remoteBuiltAt) return false;
  return Date.now() - cached.savedAtMs < TILE_TTL_MS;
}

export async function readCachedManifest(): Promise<{ builtAt: string; cells: string[]; fetchedAtMs: number } | null> {
  const dir = ensureDir(ROOT_DIR_NAME);
  return readJsonFile(new File(dir, "squares_manifest.json"));
}

export async function writeCachedManifest(builtAt: string, cells: Iterable<string>): Promise<void> {
  const dir = ensureDir(ROOT_DIR_NAME);
  await writeJsonFile(new File(dir, "squares_manifest.json"), {
    builtAt,
    cells: [...cells],
    fetchedAtMs: Date.now(),
  });
}

export async function readCachedFixes(routeId: string): Promise<{ savedAt: string; fixes: StopFix[] } | null> {
  const dir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  return readJsonFile(new File(dir, `${routeId}.fixes.json`));
}

export async function writeCachedFixes(routeId: string, fixes: StopFix[]): Promise<void> {
  const dir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  await writeJsonFile(new File(dir, `${routeId}.fixes.json`), {
    savedAt: new Date().toISOString(),
    fixes,
  });
}

export async function listSavedRoutes(): Promise<SavedRouteMeta[]> {
  const dir = ensureDir(ROOT_DIR_NAME);
  const list = await readJsonFile<SavedRouteMeta[]>(new File(dir, "routes_index.json"));
  return Array.isArray(list) ? list : [];
}

export async function saveRoute(payload: StoredRoutePayload): Promise<void> {
  const root = ensureDir(ROOT_DIR_NAME);
  const routesDir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  await writeJsonFile(new File(routesDir, `${payload.meta.id}.json`), payload);

  const index = await listSavedRoutes();
  const next = [payload.meta, ...index.filter((r) => r.id !== payload.meta.id)];
  await writeJsonFile(new File(root, "routes_index.json"), next);
}

export async function loadSavedRoute(id: string): Promise<StoredRoutePayload | null> {
  const routesDir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  return readJsonFile<StoredRoutePayload>(new File(routesDir, `${id}.json`));
}

export async function deleteSavedRoute(id: string): Promise<void> {
  const root = ensureDir(ROOT_DIR_NAME);
  const routesDir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  const file = new File(routesDir, `${id}.json`);
  if (file.exists) file.delete();
  const fixesFile = new File(routesDir, `${id}.fixes.json`);
  if (fixesFile.exists) fixesFile.delete();
  const samplesFile = new File(routesDir, `${id}.samples.json`);
  if (samplesFile.exists) samplesFile.delete();
  const posFile = new File(routesDir, `${id}.pos.json`);
  if (posFile.exists) posFile.delete();
  const index = await listSavedRoutes();
  await writeJsonFile(
    new File(root, "routes_index.json"),
    index.filter((r) => r.id !== id),
  );
}

export async function loadSettings(): Promise<AppSettings> {
  const root = ensureDir(ROOT_DIR_NAME);
  const saved = await readJsonFile<Partial<AppSettings>>(new File(root, "settings.json"));
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const root = ensureDir(ROOT_DIR_NAME);
  await writeJsonFile(new File(root, "settings.json"), settings);
}

export async function loadActiveRouteId(): Promise<string | null> {
  const root = ensureDir(ROOT_DIR_NAME);
  const state = await readJsonFile<{ activeRouteId: string | null }>(new File(root, "active.json"));
  return state?.activeRouteId ?? null;
}

export async function saveActiveRouteId(activeRouteId: string | null): Promise<void> {
  const root = ensureDir(ROOT_DIR_NAME);
  await writeJsonFile(new File(root, "active.json"), { activeRouteId });
}

export async function loadPaceSamples(routeId: string): Promise<PositionSample[]> {
  const routesDir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  const list = await readJsonFile<PositionSample[]>(new File(routesDir, `${routeId}.samples.json`));
  return Array.isArray(list) ? list : [];
}

export async function savePaceSamples(routeId: string, samples: PositionSample[]): Promise<void> {
  const routesDir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  // Keep up to the most recent 400 samples (~100 min at 15s intervals).
  await writeJsonFile(new File(routesDir, `${routeId}.samples.json`), samples.slice(-400));
}

export async function loadRoutePosition(routeId: string): Promise<number> {
  const routesDir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  const state = await readJsonFile<{ alongM?: number }>(new File(routesDir, `${routeId}.pos.json`));
  return typeof state?.alongM === "number" && Number.isFinite(state.alongM) ? Math.max(0, state.alongM) : 0;
}

export async function saveRoutePosition(routeId: string, alongM: number): Promise<void> {
  const routesDir = ensureDir(ROOT_DIR_NAME, ROUTES_DIR_NAME);
  await writeJsonFile(new File(routesDir, `${routeId}.pos.json`), {
    alongM: Math.max(0, alongM),
    updatedAtMs: Date.now(),
  });
}

export async function getTileCacheStats(): Promise<{ tileCount: number; totalBytes: number }> {
  const dir = ensureDir(ROOT_DIR_NAME, TILES_DIR_NAME);
  const entries = dir.list();
  let tileCount = 0;
  let totalBytes = 0;
  for (const item of entries) {
    if (item instanceof File && item.name.endsWith(".json")) {
      tileCount++;
      totalBytes += item.size ?? 0;
    }
  }
  return { tileCount, totalBytes };
}

export async function clearTileCache(): Promise<void> {
  const dir = ensureDir(ROOT_DIR_NAME, TILES_DIR_NAME);
  if (dir.exists) {
    dir.delete();
  }
  ensureDir(ROOT_DIR_NAME, TILES_DIR_NAME);
}

const MAX_PLACE_CACHE_ENTRIES = 2500;

export async function loadPlaceCache(): Promise<Record<string, string>> {
  const root = ensureDir(ROOT_DIR_NAME);
  const raw = await readJsonFile<Record<string, unknown>>(new File(root, "places_cache.json"));
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" && v.trim()) out[k] = v.trim();
  }
  return out;
}

export async function savePlaceCache(cache: Record<string, string>): Promise<void> {
  const root = ensureDir(ROOT_DIR_NAME);
  const entries = Object.entries(cache);
  const trimmed =
    entries.length > MAX_PLACE_CACHE_ENTRIES
      ? Object.fromEntries(entries.slice(entries.length - MAX_PLACE_CACHE_ENTRIES))
      : cache;
  await writeJsonFile(new File(root, "places_cache.json"), trimmed);
}
