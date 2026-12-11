// Automatic GPS-nearby compact plain-text feed for Garmin Connect IQ Data Fields:
//   GET /garmin/nearby?lat=<lat>&lon=<lon>&hdg=<deg>&radiusKm=<km>&limit=<n>&cat=FW&now=<epochMin>
import type { Env } from "../../src/env.ts";
import { buildNearbyFeed, parseNearbyQuery } from "../../src/garmin-nearby.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const parsed = parseNearbyQuery(new URL(request.url).searchParams);
  if (!parsed.ok) {
    return new Response(parsed.error, {
      status: 400,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      },
    });
  }

  const text = await buildNearbyFeed(env, request.url, parsed.query);
  return new Response(text, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=180",
      "access-control-allow-origin": "*",
    },
  });
};
