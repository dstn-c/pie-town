// Overpass API client: one `around` query per route chunk, run sequentially,
// with retry/backoff and an on-disk response cache keyed by query hash
// (not by endpoint, so a mirror or --offline reuses the same cache).

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LatLon } from "./geo.ts";

export const DEFAULT_OVERPASS_URL = "https://overpass-api.de/api/interpreter";

export interface OsmElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  center?: LatLon;
  tags?: Record<string, string>;
}

/** Tag filters for everything the classifier can use. Keep in sync with classify.ts. */
const FILTERS = [
  `[amenity~"^(restaurant|cafe|fast_food|fuel|drinking_water|water_point)$"]`,
  `[shop~"^(convenience|supermarket|general|bicycle)$"]`,
  `[natural=spring]`,
  `[tourism~"^(hotel|motel|guest_house|hostel|camp_site)$"]`,
];

export function buildQuery(points: LatLon[], radiusM: number, timeoutS = 180): string {
  const coords = points.map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(",");
  const around = `(around:${Math.round(radiusM)},${coords})`;
  const body = FILTERS.map((f) => `  nwr${around}${f};`).join("\n");
  return `[out:json][timeout:${timeoutS}];\n(\n${body}\n);\nout center tags;\n`;
}

export interface OverpassOptions {
  url?: string;
  cacheDir?: string | null;
  /** Only read the cache; fail on a miss. */
  offline?: boolean;
  maxAttempts?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);

export async function runQuery(query: string, opts: OverpassOptions = {}): Promise<OsmElement[]> {
  const {
    url = DEFAULT_OVERPASS_URL,
    cacheDir = null,
    offline = false,
    maxAttempts = 5,
    fetchImpl = fetch,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    log = () => {},
  } = opts;

  const key = createHash("sha256").update(query).digest("hex").slice(0, 32);
  const cachePath = cacheDir ? join(cacheDir, `${key}.json`) : null;

  if (cachePath) {
    try {
      return parseResponse(await readFile(cachePath, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  if (offline) throw new Error(`Overpass cache miss in --offline mode (${key})`);

  let lastErr = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "pie-town-prep/0.1 (+https://github.com/dstn-c/pie-town)",
        },
        body: `data=${encodeURIComponent(query)}`,
      });
    } catch (e) {
      lastErr = `network error: ${(e as Error).message}`;
      res = undefined as unknown as Response;
    }
    if (res?.ok) {
      const text = await res.text();
      const elements = parseResponse(text);
      if (cachePath) {
        await mkdir(cacheDir!, { recursive: true });
        await writeFile(cachePath, text);
      }
      return elements;
    }
    if (res) {
      lastErr = `HTTP ${res.status}`;
      if (!RETRY_STATUS.has(res.status)) {
        throw new Error(`Overpass ${lastErr}: ${(await res.text()).slice(0, 300)}`);
      }
    }
    if (attempt < maxAttempts) {
      const waitMs = 5000 * 3 ** (attempt - 1);
      log(`Overpass ${lastErr}; retrying in ${waitMs / 1000}s (attempt ${attempt + 1}/${maxAttempts})`);
      await sleep(waitMs);
    }
  }
  throw new Error(`Overpass failed after ${maxAttempts} attempts (${lastErr})`);
}

function parseResponse(text: string): OsmElement[] {
  const json = JSON.parse(text) as { elements?: OsmElement[]; remark?: string };
  // Overpass reports timeouts/out-of-memory as HTTP 200 with a `remark`.
  if (json.remark && /error|timed out|runtime/i.test(json.remark)) {
    throw new Error(`Overpass error: ${json.remark}`);
  }
  return json.elements ?? [];
}

/** Runs all chunk queries in order and merges elements by type/id. */
export async function fetchPois(
  chunks: LatLon[][],
  radiusM: number,
  opts: OverpassOptions = {},
): Promise<OsmElement[]> {
  const byKey = new Map<string, OsmElement>();
  for (let i = 0; i < chunks.length; i++) {
    opts.log?.(`Overpass chunk ${i + 1}/${chunks.length}`);
    for (const el of await runQuery(buildQuery(chunks[i], radiusM), opts)) {
      byKey.set(`${el.type}/${el.id}`, el);
    }
  }
  return [...byKey.values()];
}
