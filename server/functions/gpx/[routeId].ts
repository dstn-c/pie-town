// Enriched GPX 1.1 download with Pie Town resupply waypoints and compact hours:
//   GET /gpx/<routeId>[.gpx]?max=<1..200>&cat=<FWLB>
import type { Env } from "../../src/env.ts";
import {
  buildRouteGpx,
  parseGpxQuery,
  ROUTE_ID_RE,
  type GpxPoi,
} from "../../src/gpx-export.ts";

const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    },
  });

export const onRequestGet: PagesFunction<Env> = async ({ env, params, request }) => {
  const rawId = String(params.routeId ?? "");
  const routeId = rawId.endsWith(".gpx") ? rawId.slice(0, -4) : rawId;
  if (!ROUTE_ID_RE.test(routeId)) return notFound();

  const row = await env.DB.prepare(
    `SELECT rv.body, r.name, r.track
     FROM route_versions rv
     LEFT JOIN routes r ON r.id = rv.route_id
     WHERE rv.route_id = ?
     ORDER BY rv.version DESC
     LIMIT 1`,
  )
    .bind(routeId)
    .first<{ body: string; name: string | null; track: string | null }>();
  if (!row) return notFound();

  let pois: GpxPoi[];
  try {
    const doc = JSON.parse(row.body) as { pois?: GpxPoi[] };
    pois = Array.isArray(doc?.pois) ? doc.pois : [];
  } catch {
    return notFound();
  }

  let track: Array<[number, number]> | null = null;
  if (row.track) {
    try {
      const parsed = JSON.parse(row.track);
      if (Array.isArray(parsed)) track = parsed as Array<[number, number]>;
    } catch {
      track = null;
    }
  }

  const q = parseGpxQuery(new URL(request.url).searchParams);
  const gpx = buildRouteGpx({
    name: row.name?.trim() || routeId,
    routeId,
    track,
    pois,
    maxWaypoints: q.maxWaypoints,
    categories: q.categories,
  });

  return new Response(gpx, {
    status: 200,
    headers: {
      "content-type": "application/gpx+xml; charset=utf-8",
      "content-disposition": `attachment; filename="${routeId}-pietown.gpx"`,
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
};
