// POST /papi/routes/:routeId/import { cell, entries: [{ id, routeMile, detourM }] }
// One map area per request: the server reads that tile and builds each stop itself
// (src/verify.ts), so riders can only add real stops from the stop map.
import { overBudget, spend } from "../../../../src/budget.ts";
import { json, problem, type Env } from "../../../../src/env.ts";
import { IMPORT_CHUNK, ROUTE_MAX_STOPS, storeStops } from "../../../../src/imports.ts";
import { ownedRoute } from "../../../../src/owned.ts";
import type { SessionUser } from "../../../../src/session.ts";
import { getTileText } from "../../../../src/tiles.ts";
import { CELL, indexTile, stopFromTile } from "../../../../src/verify.ts";

export const onRequestPost: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, params, request }) => {
  const routeId = String(params.routeId);
  if (!(await ownedRoute(env, routeId, data.user.id))) return problem(404, "No such route of yours");
  if (!(await spend(env, data.user.id, "import"))) return problem(429, overBudget("import"));
  let body: any;
  try {
    body = await request.json();
  } catch {
    return problem(400, "Body must be JSON");
  }
  const cell = String(body?.cell ?? "");
  if (!CELL.test(cell)) return problem(400, "bad cell");
  if (!Array.isArray(body.entries) || body.entries.length === 0 || body.entries.length > IMPORT_CHUNK) {
    return problem(400, `entries: 1–${IMPORT_CHUNK} per request`);
  }
  const placed = await env.DB.prepare("SELECT COUNT(*) AS n FROM route_stops WHERE route_id = ?").bind(routeId).first<{ n: number }>();
  if ((placed?.n ?? 0) + body.entries.length > ROUTE_MAX_STOPS) return problem(413, `A route can have up to ${ROUTE_MAX_STOPS} stops`);

  const tileText = await getTileText(env, `${cell}.json`, request.url);
  if (tileText === null) return problem(400, `No stop map at ${cell}`);
  const tile = indexTile(tileText);
  const rows = [];
  for (const e of body.entries) {
    const r = stopFromTile(tile, cell, e);
    if (typeof r === "string") return problem(400, `Stop not added: ${r}`);
    rows.push(r);
  }
  const newStops = await storeStops(env.DB, routeId, rows, `import by ${data.user.tag} (#${data.user.id})`);
  return json({ ok: true, placed: rows.length, newStops });
};
