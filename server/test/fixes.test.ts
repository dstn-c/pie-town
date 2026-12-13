// GET /fixes: riders' fixes by stop-map square, for the Karoo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet } from "../functions/fixes.ts";
import { testDb } from "./d1.ts";

async function get(d1: any, query: string) {
  const r: Response = await onRequestGet({ env: { DB: d1 }, request: new Request(`http://localhost/fixes${query}`) } as any);
  return { status: r.status, body: await r.json() as any };
}

test("lists edited and non-OSM stops in the asked squares only", async () => {
  const { db, d1 } = testDb();
  db.exec(`INSERT INTO stops (id, name, category, lat, lon, tz, hours, phone, closed, updated_at) VALUES
    ('osm:node/1', 'Overland Foods', 'food', 40.58, -105.08, 'America/Denver', 'Mo-Su 07:00-20:00', '+1 970-555-0100', 0, 'a'),
    ('osm:node/2', 'Untouched', 'food', 40.59, -105.07, 'America/Denver', NULL, NULL, 0, 'a'),
    ('gpx:creek', 'Creek', 'water', 40.6, -105.1, 'America/Denver', NULL, NULL, 0, 'a'),
    ('osm:node/3', 'Far away', 'food', 45.0, -110.0, 'America/Denver', NULL, NULL, 1, 'a');
    INSERT INTO changes (stop_id, at, by, field, old, new) VALUES
    ('osm:node/1', 'b', 'Rider #1', 'hours', NULL, 'Mo-Su 07:00-20:00'),
    ('osm:node/3', 'b', 'Rider #1', 'closed', '0', '1');`);
  const { status, body } = await get(d1, "?cells=162_-421");
  assert.equal(status, 200);
  assert.deepEqual(body.stops.map((s: any) => s.id).sort(), ["gpx:creek", "osm:node/1"]);
  assert.equal(body.stops.find((s: any) => s.id === "osm:node/1").hours, "Mo-Su 07:00-20:00");
  assert.equal(body.stops.find((s: any) => s.id === "osm:node/1").phone, "+1 970-555-0100");
  const far = await get(d1, "?cells=180_-440,162_-421");
  assert.equal(far.body.stops.find((s: any) => s.id === "osm:node/3").closed, true);
});

test("refuses bad or too many squares", async () => {
  const { d1 } = testDb();
  assert.equal((await get(d1, "")).status, 400);
  assert.equal((await get(d1, "?cells=abc")).status, 400);
  const many = Array.from({ length: 801 }, (_, i) => `${i}_1`).join(",");
  assert.equal((await get(d1, `?cells=${many}`)).status, 400);
});
