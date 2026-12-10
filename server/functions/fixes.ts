// GET /fixes?cells=162_-421,163_-421: riders' fixes to stops in those stop-map squares, for the
// Karoo (src/fixes.ts). Public and read-only; short cache so a fix reaches riders within minutes.
import { json, type Env } from "../src/env.ts";
import { bboxOf, cellOf, FIXES_SQL, fixJson, parseCells, type FixRow } from "../src/fixes.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const cells = parseCells(new URL(request.url).searchParams.get("cells"));
  if (!cells) return json({ error: "cells: up to 800 squares like 162_-421, comma-separated" }, { status: 400 });
  const want = new Set(cells);
  const [a, b, c, d] = bboxOf(cells);
  const { results } = await env.DB.prepare(FIXES_SQL).bind(a, b, c, d).all<FixRow>();
  const stops = results.filter((r) => want.has(cellOf(r.lat, r.lon))).map(fixJson);
  return json(
    { attribution: "Stop data © OpenStreetMap contributors (ODbL), plus Pie Town edits", stops },
    { headers: { "cache-control": "public, max-age=300" } },
  );
};
