// Stop-map tile loading and HTTP serving: reads from the R2 `TILES` bucket first
// (under the `v2/` key prefix) and falls back cleanly to `env.ASSETS` so local dev
// and pre-upload deploys continue working with zero downtime.
import type { Env } from "./env.ts";
import { TILE_FORMAT } from "./verify.ts";

export type TileEnv = Pick<Env, "TILES"> & Partial<Pick<Env, "ASSETS">>;

export const TILE_R2_PREFIX = `v${TILE_FORMAT}/`;
export const TILE_CACHE_CONTROL = "public, max-age=3600";

/** Strict allowlist for relative paths under `/tiles/v2/`. */
export const VALID_TILE_PATH =
  /^(index\.json|squares\.txt|regions\.json|-?\d{1,4}_-?\d{1,4}\.json|parts\/-?\d{1,4}_-?\d{1,4}\.\d+\.json|hours\/-?\d{1,4}_-?\d{1,4}\.json)$/;

export function isValidTilePath(relPath: string): boolean {
  return VALID_TILE_PATH.test(relPath);
}

export function joinTilePath(param: string | readonly string[] | undefined): string {
  if (typeof param === "string") return param;
  if (Array.isArray(param)) return param.join("/");
  return "";
}

export function tileR2Key(relPath: string): string {
  return `${TILE_R2_PREFIX}${relPath}`;
}

export function tileContentType(relPath: string): string {
  return relPath.endsWith(".txt") ? "text/plain; charset=utf-8" : "application/json; charset=utf-8";
}

export function hasTileSource(env: TileEnv): boolean {
  return typeof env.TILES?.get === "function" || typeof env.ASSETS?.fetch === "function";
}

function formatEtag(obj: Pick<R2Object, "etag" | "httpEtag">): string | null {
  if (obj.httpEtag) return obj.httpEtag;
  if (!obj.etag) return null;
  return obj.etag.startsWith('"') || obj.etag.startsWith('W/"') ? obj.etag : `"${obj.etag}"`;
}

function stripWeak(tag: string): string {
  const t = tag.trim();
  return t.startsWith("W/") ? t.slice(2).trim() : t;
}

function etagMatches(ifNoneMatch: string | null, etag: string | null): boolean {
  if (!ifNoneMatch || !etag) return false;
  const target = stripWeak(etag);
  for (const part of ifNoneMatch.split(",")) {
    const candidate = part.trim();
    if (candidate === "*" || stripWeak(candidate) === target) return true;
  }
  return false;
}

async function cancelBody(body: unknown): Promise<void> {
  if (body && typeof (body as ReadableStream).cancel === "function") {
    await (body as ReadableStream).cancel().catch(() => {});
  }
}

/** Read a validated tile file's UTF-8 text: R2 (`v2/<relPath>`) first, `ASSETS` fallback. */
export async function getTileText(env: TileEnv, relPath: string, requestUrl: string): Promise<string | null> {
  if (!isValidTilePath(relPath)) return null;

  if (typeof env.TILES?.get === "function") {
    const obj = await env.TILES.get(tileR2Key(relPath));
    if (obj !== null) return await obj.text();
  }

  if (typeof env.ASSETS?.fetch === "function") {
    const res = await env.ASSETS.fetch(new URL(`/tiles/v${TILE_FORMAT}/${relPath}`, requestUrl));
    if (res.ok) return await res.text();
  }

  return null;
}

/** Serve a `/tiles/v2/<relPath>` GET or HEAD request from R2 with `ASSETS` fallback. */
export async function getTileResponse(env: TileEnv, relPath: string, request: Request): Promise<Response> {
  const isHead = request.method.toUpperCase() === "HEAD";
  const notFound = () =>
    new Response(isHead ? null : "Not found", { status: 404, headers: { "cache-control": "no-store" } });

  if (!isValidTilePath(relPath)) return notFound();

  if (typeof env.TILES?.get === "function" || (isHead && typeof env.TILES?.head === "function")) {
    const key = tileR2Key(relPath);
    const obj = isHead && typeof env.TILES.head === "function"
      ? await env.TILES.head(key)
      : await env.TILES.get(key);

    if (obj !== null) {
      const etag = formatEtag(obj);
      const headers = new Headers();
      if (typeof obj.writeHttpMetadata === "function") obj.writeHttpMetadata(headers);
      headers.set("content-type", tileContentType(relPath));
      headers.set("cache-control", TILE_CACHE_CONTROL);
      headers.set("access-control-allow-origin", "*");
      if (etag) headers.set("etag", etag);

      const body = "body" in obj ? obj.body : null;
      if (etagMatches(request.headers.get("if-none-match"), etag)) {
        await cancelBody(body);
        return new Response(null, { status: 304, headers });
      }
      if (typeof obj.size === "number" && obj.size >= 0) {
        headers.set("content-length", String(obj.size));
      }
      if (isHead) {
        await cancelBody(body);
        return new Response(null, { status: 200, headers });
      }
      return new Response(body as BodyInit | null, { status: 200, headers });
    }
  }

  if (typeof env.ASSETS?.fetch === "function") {
    const assetUrl = new URL(`/tiles/v${TILE_FORMAT}/${relPath}`, request.url);
    const assetRes = await env.ASSETS.fetch(assetUrl);
    if (assetRes.ok || assetRes.status === 304) {
      const headers = new Headers(assetRes.headers);
      if (!headers.has("content-type")) headers.set("content-type", tileContentType(relPath));
      if (!headers.has("cache-control")) headers.set("cache-control", TILE_CACHE_CONTROL);
      if (!headers.has("access-control-allow-origin")) headers.set("access-control-allow-origin", "*");
      if (isHead || assetRes.status === 304) {
        await cancelBody(assetRes.body);
        return new Response(null, { status: assetRes.status, headers });
      }
      return new Response(assetRes.body, { status: assetRes.status, headers });
    }
    if (isHead) {
      await cancelBody(assetRes.body);
      return new Response(null, { status: assetRes.status, headers: assetRes.headers });
    }
    return assetRes;
  }

  return notFound();
}
