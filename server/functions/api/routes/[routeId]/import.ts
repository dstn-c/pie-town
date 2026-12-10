import { json, problem, type Env } from "../../../../src/env.ts";
import { IMPORT_CHUNK, importStop, storeStops } from "../../../../src/imports.ts";

/**
 * POST /api/routes/:routeId/import  { pois: [...] } (≤ IMPORT_CHUNK route-file POIs)
 * Adds the stops (existing ones keep their edits) and places them on the route.
 * One statement per table, so a chunk costs the Worker almost no CPU.
 */
export const onRequestPost: PagesFunction<Env, any, { user: string }> = async ({ env, params, request, data }) => {
  const routeId = String(params.routeId);
  const route = await env.DB.prepare("SELECT id FROM routes WHERE id = ?").bind(routeId).first();
  if (!route) return problem(404, `No route ${routeId}`);
  let body: any;
  try {
    body = await request.json();
  } catch {
    return problem(400, "Body must be JSON");
  }
  if (!Array.isArray(body?.pois) || body.pois.length === 0 || body.pois.length > IMPORT_CHUNK) {
    return problem(400, `pois: 1–${IMPORT_CHUNK} stops per request`);
  }
  const rows = [];
  for (const p of body.pois) {
    const r = importStop(p);
    if (typeof r === "string") return problem(400, `Stop not valid: ${r}`);
    rows.push(r);
  }
  if (JSON.stringify(rows).length > 95_000) return problem(413, "Chunk too large; send fewer stops per request");
  const newStops = await storeStops(env.DB, routeId, rows, `import:${data.user}`);
  return json({ ok: true, placed: rows.length, newStops });
};
