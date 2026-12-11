import { parseFixesPayload } from "../core/fixes.ts";
import type { StopFix } from "../core/types.ts";
import type { RouteData, TileRecord } from "../prep/index.ts";

export const DEFAULT_BASE_URL = "https://pie-town-routes.pages.dev";

export interface SquaresManifest {
  builtAt: string;
  /** Cells that have at least one OSM stop (strip any `*N` part suffix). */
  cells: Set<string>;
}

export interface CatalogEntry {
  id: string;
  name: string;
  updateUrl: string;
  version: number;
  generatedAt: string;
  bytes: number;
  stops: number;
  lastStopMile: number | null;
  raceStart: string | null;
  raceDays: number | null;
  addedBy: string | null;
}

export interface RouteLatestManifest {
  routeId: string;
  version: number;
  generatedAt: string;
  file: string;
  bytes: number;
  sha256: string;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return (await res.json()) as T;
}

export async function fetchSquaresManifest(baseUrl = DEFAULT_BASE_URL): Promise<SquaresManifest> {
  const url = `${baseUrl.replace(/\/+$/, "")}/tiles/v2/squares.txt`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching squares.txt`);
  const text = await res.text();
  const lines = text.trim().split(/\r?\n/);
  const builtAt = lines[0]?.trim() ?? "";
  const cells = new Set<string>();
  const rawList = lines[1] ?? "";
  for (const token of rawList.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const star = trimmed.indexOf("*");
    cells.add(star >= 0 ? trimmed.slice(0, star) : trimmed);
  }
  return { builtAt, cells };
}

export async function fetchTile(cell: string, baseUrl = DEFAULT_BASE_URL): Promise<TileRecord[]> {
  return fetchJson<TileRecord[]>(`${baseUrl.replace(/\/+$/, "")}/tiles/v2/${cell}.json`);
}

export async function fetchFixes(cells: readonly string[], baseUrl = DEFAULT_BASE_URL): Promise<StopFix[]> {
  if (cells.length === 0) return [];
  const base = baseUrl.replace(/\/+$/, "");
  const chunkSize = 600;
  const all: StopFix[] = [];
  for (let i = 0; i < cells.length; i += chunkSize) {
    const chunk = cells.slice(i, i + chunkSize);
    const payload = await fetchJson<unknown>(`${base}/fixes?cells=${encodeURIComponent(chunk.join(","))}`);
    all.push(...parseFixesPayload(payload));
  }
  return all;
}

export async function fetchCatalog(baseUrl = DEFAULT_BASE_URL): Promise<CatalogEntry[]> {
  const res = await fetchJson<{ routes?: CatalogEntry[] }>(`${baseUrl.replace(/\/+$/, "")}/catalog`);
  return Array.isArray(res.routes) ? res.routes : [];
}

export async function fetchCatalogRoute(updateUrl: string): Promise<RouteData> {
  const manifest = await fetchJson<RouteLatestManifest>(updateUrl);
  const fileUrl = new URL(manifest.file, updateUrl).toString();
  return fetchJson<RouteData>(fileUrl);
}
