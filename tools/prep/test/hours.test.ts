import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildRouteData, normalizeName } from "../src/build.ts";
import { categoryOf, fuzzyNamesMatch, importCommunity, toIsoDate } from "../src/community.ts";
import { parseCsv, readTable, toCsv } from "../src/csv.ts";
import { parseGpx } from "../src/gpx.ts";
import { applyOverrides, baseId, CHECKLIST_COLUMNS, makeChecklist } from "../src/overrides.ts";
import { buildRoute, pointAtAlong, SegmentIndex } from "../src/route.ts";

const route = buildRoute(parseGpx(readFileSync(new URL("./fixtures/mini.gpx", import.meta.url), "utf8")).points);
const elements = JSON.parse(readFileSync(new URL("./fixtures/overpass-mini.json", import.meta.url), "utf8")).elements;
const checkHours = (h: string) => (/maybe|am\b/.test(h) ? "unexpected token" : null);
const tzLookup = () => "America/Denver";

function build() {
  return buildRouteData({
    route, elements, routeId: "mini", version: 1, generatedAt: "2026-12-08T00:00:00Z",
    corridorM: 1000, tzLookup, checkHours,
  });
}
const byId = (pois: Array<{ id: string }>, id: string) => pois.find((p) => p.id === id) as any;

// --- CSV ---------------------------------------------------------------

test("parseCsv handles BOM, CRLF, quotes, escaped quotes, embedded newlines and blank lines", () => {
  const rows = parseCsv('﻿a,b,c\r\n1,"x, ""y""","multi\nline"\r\n\r\n,,\n2,,last');
  assert.deepEqual(rows, [
    ["a", "b", "c"],
    ["1", 'x, "y"', "multi\nline"],
    ["2", "", "last"],
  ]);
  assert.throws(() => parseCsv('a\n"open'), /unterminated/);
});

test("toCsv → readTable round trip with normalized headers", () => {
  const csv = toCsv(["id", "Route Mile", "notes"], [{ id: "osm:node/1", "Route Mile": 3.5, notes: 'Cash, "only"' }, { id: "x" }]);
  assert.ok(csv.startsWith("﻿id,Route Mile,notes\r\n"));
  assert.deepEqual(readTable(csv), [
    { id: "osm:node/1", routemile: "3.5", notes: 'Cash, "only"' },
    { id: "x", routemile: "", notes: "" },
  ]);
});

// --- Overrides and checklist --------------------------------------------

const overrideRows: Array<Record<string, string>> = [
  { id: "osm:node/10", hours: "Mo-Su 06:00-14:00", hoursverifiedat: "2026-11-30" },
  { id: "osm:node/3", notes: "Tap off in winter" },
  { id: "osm:node/8", closed: "yes" },
  { id: "osm:node/9", hours: "sometimes maybe" },
  { id: "osm:node/999", name: "Gone Store", hours: "24/7" },
  { id: "osm:node/1", hourssource: "bogus" },
  { id: "osm:node/5", name: "no edits" },
];

test("applyOverrides: hours default to phone_call, all passes, closed, errors, unknown ids", () => {
  const { data } = build();
  const { closedIds, report } = applyOverrides(data.pois, overrideRows, checkHours);

  const diner = byId(data.pois, "osm:node/10");
  assert.equal(diner.hours, "Mo-Su 06:00-14:00");
  assert.equal(diner.hoursSource, "phone_call");
  assert.equal(diner.hoursVerifiedAt, "2026-11-30");

  assert.equal(byId(data.pois, "osm:node/3").notes, "Tap off in winter");
  assert.equal(byId(data.pois, "osm:node/3#p2").notes, "Tap off in winter");

  assert.deepEqual([...closedIds], ["osm:node/8"]);
  assert.equal(byId(data.pois, "osm:node/9").hours, "Tu-Su 07:00-14:00"); // invalid edit not applied
  assert.equal(byId(data.pois, "osm:node/1").hoursSource, "osm");
  assert.deepEqual(report.unknownIds, ["osm:node/999"]);
  assert.equal(report.applied, 5);
  assert.deepEqual(report.errors.map((e) => e.id), ["osm:node/9", "osm:node/1"]);
});

test("makeChecklist: food/lodging/bike + edited POIs, first pass only, prefilled edits, orphans kept", () => {
  const { data, extras } = build();
  applyOverrides(data.pois, overrideRows, checkHours);
  const rows = makeChecklist(data.pois, extras, overrideRows, new Set(["sometimes maybe"]));

  assert.deepEqual(rows.map((r) => r.id), [
    "osm:node/1", "osm:node/8", "osm:node/9", "osm:node/10", "osm:node/3", "osm:way/7#lodging", "osm:node/999",
  ]);
  const merc = rows[0];
  assert.equal(merc.town, "Atlantic City");
  assert.equal(merc.phone, "+1 307 555 0100");
  assert.equal(merc.status, "unverified (osm)");
  assert.equal(rows[1].closed, "yes");
  assert.equal(rows[1].status, "hours unparseable");
  assert.equal(rows[3].status, "verified 2026-11-30");
  assert.equal(rows[3].hours, "Mo-Su 06:00-14:00");
  assert.equal(rows[4].category, "water"); // on the list only because it has an edit
  assert.equal(rows[4].notes, "Tap off in winter");
  assert.equal(rows[5].status, "no hours");
  assert.equal(rows[6].status, "not found in this run");
  assert.equal(rows[6].hours, "24/7");
});

test("checklist CSV round trip: feeding it back reproduces the same edits", () => {
  const first = build();
  applyOverrides(first.data.pois, overrideRows, checkHours);
  const csv = toCsv([...CHECKLIST_COLUMNS], makeChecklist(first.data.pois, first.extras, overrideRows));

  const second = build();
  const { closedIds } = applyOverrides(second.data.pois, readTable(csv), checkHours);
  assert.deepEqual([...closedIds], ["osm:node/8"]);
  for (const id of ["osm:node/10", "osm:node/9", "osm:node/1", "osm:node/3", "osm:node/3#p2"]) {
    assert.deepEqual(byId(second.data.pois, id), byId(first.data.pois, id), id);
  }
});

// --- Community sheets -----------------------------------------------------

const SHEET = `Store,Town,Mile,Lat,Lon,Hours,Last Verified,Notes,Type
Mercantile,Atlantic City,,45.0501,-110.0029,Mo-Sa 07:00-21:00,5/1/2026,Cash preferred,Grocery
Diner,,7.5,,,7am-9pm daily,,Pie!,Restaurant
Pie Shack,,12,,,,,,food
Far Store,,,46.0,-110,,,,store
No Place,,,,,,,,
"Water, ""Pine"" tap",,,45.1004,-109.9665,,,,water
Lone Spring,,,45.1006,-109.9602,,,Reliable in June,water
`;

test("fuzzyNamesMatch: same business, different spelling; not different businesses", () => {
  const m = (a: string, b: string) => fuzzyNamesMatch(normalizeName(a), normalizeName(b));
  assert.ok(m("Heavens Peak Organic Market", "Heavens Peak Organics Market"));
  assert.ok(m("Lambkins", "Lambkin's of Lincoln Restaurant"));
  assert.ok(m("Blackfoot Ovando Inn", "Blackfoot Commercial Company & Ovando Inn"));
  assert.ok(m("Colter Bay Village Convenience Store", "Colter Bay Convenience Store"));
  assert.ok(!m("Big Sky Motel", "Blue Sky Motel"));
  assert.ok(!m("Rooftop Coffee Roasters", "Big Bang Bagels"));
  assert.ok(!m("Lodging Options", "Powder Mountain Lodge"));
});

test("helpers: categoryOf, toIsoDate, pointAtAlong", () => {
  assert.equal(categoryOf("Grocery"), "food");
  assert.equal(categoryOf("Spigot"), "water");
  assert.equal(categoryOf("Motel"), "lodging");
  assert.equal(categoryOf("Bike shop"), "bike");
  assert.equal(toIsoDate("5/1/2026"), "2026-05-01");
  assert.equal(toIsoDate("12/31/25"), "2025-12-31");
  assert.equal(toIsoDate("2026-06-01"), "2026-06-01");
  assert.equal(toIsoDate("last summer"), null);
  const p = pointAtAlong(route, route.cumDistM[20]);
  assert.deepEqual([p.lat, p.lon], [45.1, -110]);
});

test("importCommunity matches by name + location, adds the rest, reports problems", () => {
  const { data, extras } = build();
  const report = importCommunity(data.pois, extras, route, new SegmentIndex(route), readTable(SHEET), { tzLookup, checkHours });

  assert.deepEqual(
    { rows: report.rows, matched: report.matched, added: report.added },
    { rows: 7, matched: 3, added: 2 },
  );
  assert.deepEqual(report.offRoute, ["Far Store"]);
  assert.deepEqual(report.noLocation, ["No Place"]);
  assert.deepEqual(report.unparsedHours, [{ name: "Diner", hours: "7am-9pm daily" }]);

  const merc = byId(data.pois, "osm:node/1");
  assert.equal(merc.hours, "Mo-Sa 07:00-21:00");
  assert.equal(merc.hoursSource, "community_sheet");
  assert.equal(merc.hoursVerifiedAt, "2026-05-01");
  assert.equal(merc.notes, "Cash preferred");

  const diner = byId(data.pois, "osm:node/10");
  assert.equal(diner.hours, null);
  assert.equal(diner.notes, "Sheet hours: 7am-9pm daily; Pie!");

  const pie = byId(data.pois, "sheet:pie-shack");
  assert.equal(pie.routeMile, 12);
  assert.equal(pie.detourM, 0);
  assert.equal(pie.lat, 45.1);
  assert.ok(Math.abs(pie.lon - -109.9042) < 0.0005, String(pie.lon));

  // Water matches OSM water by distance alone (names differ across sources).
  assert.equal(byId(data.pois, "osm:node/3").notes, 'Also listed as "Lone Spring"; Reliable in June');
  assert.equal(byId(data.pois, "osm:node/3#p2").notes, 'Also listed as "Lone Spring"; Reliable in June');

  // Out-and-back: the sheet water tap gets one entry per pass.
  assert.ok(byId(data.pois, "sheet:water-pine-tap"));
  assert.ok(byId(data.pois, "sheet:water-pine-tap#p2"));
  assert.equal(baseId("sheet:water-pine-tap#p2"), "sheet:water-pine-tap");

  for (let i = 1; i < data.pois.length; i++) assert.ok(data.pois[i].routeMile >= data.pois[i - 1].routeMile);
});
