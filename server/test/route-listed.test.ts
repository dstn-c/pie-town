// Which routes the public Races page shows: catalog keeps every route (Karoos need them all) but
// flags `listed`; moderators toggle it through /api/routes/:id/settings.
import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequestGet as catalog } from "../functions/catalog.ts";
import { onRequestPatch as settings } from "../functions/api/routes/[routeId]/settings.ts";
import { testDb } from "./d1.ts";

function setup() {
  const { db, d1 } = testDb();
  db.exec(`INSERT INTO routes (id, name, race_start, race_days, current_version, changed_since) VALUES
      ('tour-divide-2027', 'Tour Divide 2027', '2027-06-10', 30, 1, 0),
      ('fc-steamboat', 'fc-steamboat', '2026-12-08', 2, 1, 0);
    INSERT INTO route_versions (route_id, version, generated_at, body, bytes, sha256, published_by, stops, last_mile) VALUES
      ('tour-divide-2027', 1, '2026-12-01T00:00:00Z', '{}', 2, 'x', 't', 10, 2661),
      ('fc-steamboat', 1, '2026-12-01T00:00:00Z', '{}', 2, 'x', 't', 5, 168);`);
  return { db, env: { DB: d1 } as any };
}
const getCatalog = async (env: any) =>
  (await (await catalog({ env, request: new Request("https://pietown.bike/catalog") } as any)).json()) as any;
const patch = (env: any, id: string, body: unknown) =>
  settings({ env, params: { routeId: id }, request: new Request("https://x/", { method: "PATCH", body: JSON.stringify(body) }) } as any);

test("new routes are unlisted but still in the catalog", async () => {
  const { env } = setup();
  const c = await getCatalog(env);
  assert.deepEqual(c.routes.map((r: any) => [r.id, r.listed]), [["tour-divide-2027", false], ["fc-steamboat", false]]);
});

test("moderators list and unlist a route without touching auto-publish", async () => {
  const { db, env } = setup();
  assert.equal((await patch(env, "tour-divide-2027", { listed: true })).status, 200);
  let c = await getCatalog(env);
  assert.equal(c.routes.find((r: any) => r.id === "tour-divide-2027").listed, true);
  assert.equal(c.routes.find((r: any) => r.id === "fc-steamboat").listed, false);
  const before = (db.prepare("SELECT auto_publish FROM routes WHERE id = 'tour-divide-2027'").get() as any).auto_publish;
  await patch(env, "tour-divide-2027", { listed: false });
  c = await getCatalog(env);
  assert.equal(c.routes.find((r: any) => r.id === "tour-divide-2027").listed, false);
  assert.equal((db.prepare("SELECT auto_publish FROM routes WHERE id = 'tour-divide-2027'").get() as any).auto_publish, before);
});

test("settings still toggles auto-publish alone, and rejects bad input", async () => {
  const { db, env } = setup();
  assert.equal((await patch(env, "fc-steamboat", { autoPublish: false })).status, 200);
  assert.equal((db.prepare("SELECT auto_publish, listed FROM routes WHERE id = 'fc-steamboat'").get() as any).auto_publish, 0);
  assert.equal((await patch(env, "fc-steamboat", {})).status, 400);
  assert.equal((await patch(env, "fc-steamboat", { listed: "yes" })).status, 400);
  assert.equal((await patch(env, "nope", { listed: true })).status, 404);
});

test("the migration keeps dated routes listed except the personal fc-steamboat ride", () => {
  // testDb applies all migrations to an empty DB, so replay 0013's UPDATE against seeded rows.
  const { db } = setup();
  db.exec("UPDATE routes SET listed = 1 WHERE race_start IS NOT NULL AND id <> 'fc-steamboat'");
  const rows = db.prepare("SELECT id, listed FROM routes ORDER BY id").all() as any[];
  assert.deepEqual(rows.map((r) => [r.id, r.listed]), [["fc-steamboat", 0], ["tour-divide-2027", 1]]);
});
