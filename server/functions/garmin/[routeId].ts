// Ultra-compact plain-text feed for Garmin Connect IQ Data Fields:
//   GET /garmin/<routeId>?from=<mile>&limit=<n>&now=<epochMin>&cat=<FWLB>
import type { Env } from "../../src/env.ts";
import { formatGarminFeed, parseGarminQuery, ROUTE_ID_RE, type RouteDocument } from "../../src/garmin.ts";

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
  const routeId = String(params.routeId ?? "");
  if (!ROUTE_ID_RE.test(routeId)) return notFound();

  const row = await env.DB.prepare(
    "SELECT body, version, last_mile FROM route_versions WHERE route_id = ? ORDER BY version DESC LIMIT 1",
  )
    .bind(routeId)
    .first<{ body: string; version: number; last_mile: number | null }>();
  if (!row) return notFound();

  let doc: RouteDocument;
  try {
    doc = JSON.parse(row.body) as RouteDocument;
  } catch {
    return notFound();
  }

  const q = parseGarminQuery(new URL(request.url).searchParams);
  const text = formatGarminFeed(doc, {
    routeId,
    version: row.version,
    lastMile: row.last_mile,
    fromMile: q.fromMile,
    lat: q.lat,
    lon: q.lon,
    includeCoords: q.includeCoords,
    limit: q.limit,
    nowMin: q.nowMin,
    categories: q.categories,
  });

  return new Response(text, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
};
