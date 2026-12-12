// GET /catalog: the published routes a Karoo can pick from (PLAN §5b phase 1). Public.
import { json, type Env } from "../src/env.ts";
import { publicBase } from "../src/publish.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const base = publicBase(request.url, env.PUBLIC_BASE_URL);
  const { results } = await env.DB.prepare(`
    SELECT r.id, r.name, r.race_start, r.race_days, r.listed, v.version, v.generated_at, v.bytes, u.tag AS owner,
      COALESCE(v.stops, 0) AS stops, v.last_mile  -- stored at publish: no per-request counting
    FROM routes r
    LEFT JOIN users u ON u.id = r.owner_id
    JOIN route_versions v ON v.route_id = r.id AND v.version = (SELECT MAX(version) FROM route_versions WHERE route_id = r.id)
    ORDER BY r.name, r.id`).all<{
      id: string; name: string | null; race_start: string | null; race_days: number; listed: number; version: number;
      generated_at: string; bytes: number; stops: number; last_mile: number | null; owner: string | null;
    }>();
  return json(
    {
      attribution: "Stop data © OpenStreetMap contributors (ODbL), plus Pie Town edits",
      routes: results.map((r) => ({
        id: r.id,
        name: r.name || r.id,
        updateUrl: `${base}/${r.id}/latest.json`,
        version: r.version,
        generatedAt: r.generated_at,
        bytes: r.bytes,
        stops: r.stops,
        lastStopMile: r.last_mile === null ? null : Math.round(r.last_mile),
        raceStart: r.race_start,
        raceDays: r.race_start ? r.race_days : null,
        addedBy: r.owner,
        listed: r.listed === 1, // shown on the public Races page
      })),
    },
    { headers: { "cache-control": "no-cache", "access-control-allow-origin": "*" } },
  );
};
