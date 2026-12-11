// GET/HEAD /tiles/v2/* — serves stop-map tiles from the R2 `TILES` bucket (`v2/` prefix)
// with graceful fallback to static `ASSETS` for local dev and pre-upload deploys.
import type { Env } from "../../../src/env.ts";
import { getTileResponse, joinTilePath } from "../../../src/tiles.ts";

const handle: PagesFunction<Env> = async ({ env, params, request }) => {
  const relPath = joinTilePath(params.path);
  return getTileResponse(env, relPath, request);
};

export const onRequestGet = handle;
export const onRequestHead = handle;
