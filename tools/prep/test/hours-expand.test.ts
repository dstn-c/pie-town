import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countryForTz,
  expandAll,
  expandOne,
  mergeSpans,
  raceWindow,
  stringifyRouteData,
  type OpeningHoursCtor,
} from "../src/hours-expand.ts";
import type { Poi } from "../src/schema.ts";

// These tests need the real opening_hours.js (npm install). Without it they skip.
let OH: OpeningHoursCtor | null = null;
try {
  const mod: any = await import("opening_hours");
  OH = mod.default ?? mod;
} catch {}
const needsLib = { skip: OH ? false : "opening_hours not installed (run npm install)" };

const min = (iso: string) => Date.parse(iso) / 60_000;
const iso = (m: number) => new Date(m * 60_000).toISOString().slice(0, 16) + "Z";
const isoSpans = (spans: Array<[number, number]>) => spans.map(([a, b]) => `${iso(a)}..${iso(b)}`);
const win = (a: string, b: string) => ({ start: min(a), end: min(b) });

function withTz<T>(tz: string, fn: () => T): T {
  const saved = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

const denver = { lat: 39.74, lon: -104.99, country: "us" };

// --- pure helpers --------------------------------------------------------

test("raceWindow covers the start date from 00:00 UTC to noon UTC after the last day", () => {
  const w = raceWindow("2027-06-11", 45);
  assert.equal(iso(w.start), "2027-06-11T00:00Z");
  assert.equal(iso(w.end), "2027-07-26T12:00Z");
  assert.throws(() => raceWindow("2027-02-30", 10), /not a real date/);
  assert.throws(() => raceWindow("6/11/2027", 10), /YYYY-MM-DD/);
  assert.throws(() => raceWindow("2027-06-11", 0), /race-days/);
});

test("mergeSpans sorts, merges touching/overlapping spans and drops empty ones", () => {
  assert.deepEqual(mergeSpans([[30, 40], [10, 20], [20, 25], [5, 5], [35, 50]]), [[10, 25], [30, 50]]);
});

test("countryForTz maps the zones a Divide route crosses", () => {
  assert.equal(countryForTz("America/Denver"), "us");
  assert.equal(countryForTz("America/Boise"), "us");
  assert.equal(countryForTz("America/Edmonton"), "ca");
  assert.equal(countryForTz("America/Vancouver"), "ca");
  assert.equal(countryForTz("America/Ciudad_Juarez"), "mx");
  assert.equal(countryForTz("Europe/Berlin"), null);
});

test("stringifyRouteData keeps number pairs on one line", () => {
  const s = stringifyRouteData({ hoursWindow: [1, 2], pois: [{ lat: 1.5, open: [[3, 4], [5, 6]] }] });
  assert.match(s, /"hoursWindow": \[1, 2\]/);
  assert.match(s, /\[3, 4\],\n\s+\[5, 6\]/);
  assert.match(s, /"lat": 1.5/);
  assert.deepEqual(JSON.parse(s).pois[0].open, [[3, 4], [5, 6]]);
});

// --- opening_hours.js ----------------------------------------------------

test("hours are evaluated in the POI's zone, not the process zone", needsLib, () => {
  const w = win("2027-06-15T00:00Z", "2027-06-16T00:00Z");
  const den = withTz("America/Denver", () => expandOne(OH!, "Mo-Su 08:00-17:00", denver, w));
  const ny = withTz("America/New_York", () => expandOne(OH!, "Mo-Su 08:00-17:00", denver, w));
  assert.deepEqual(isoSpans(den.open), ["2027-06-15T14:00Z..2027-06-15T23:00Z"]);
  assert.deepEqual(isoSpans(ny.open), ["2027-06-15T12:00Z..2027-06-15T21:00Z"]);
});

test("overnight hours across the spring DST change stay correct", needsLib, () => {
  const w = win("2027-03-13T12:00Z", "2027-03-15T12:00Z");
  const r = withTz("America/Denver", () => expandOne(OH!, "Mo-Su 22:00-02:00", denver, w));
  // Sat 22:00 MST → Sun 02:00 MST (= 03:00 MDT); Sun 22:00 MDT → Mon 02:00 MDT.
  assert.deepEqual(isoSpans(r.open), ["2027-03-14T05:00Z..2027-03-14T09:00Z", "2027-03-15T04:00Z..2027-03-15T08:00Z"]);
});

test("US public holidays close a 'PH off' store, including the observed Monday", needsLib, () => {
  // 2027-07-04 is a Sunday, so Monday 07-05 is the observed holiday.
  const w = win("2027-07-03T06:00Z", "2027-07-07T06:00Z");
  const r = withTz("America/Denver", () => expandOne(OH!, "Mo-Su 08:00-17:00; PH off", denver, w));
  assert.deepEqual(isoSpans(r.open), ["2027-07-03T14:00Z..2027-07-03T23:00Z", "2027-07-06T14:00Z..2027-07-06T23:00Z"]);
});

test("Canada Day closes a 'PH off' store in Alberta", needsLib, () => {
  const w = win("2027-06-30T06:00Z", "2027-07-02T06:00Z");
  const r = withTz("America/Edmonton", () =>
    expandOne(OH!, "Mo-Su 08:00-17:00; PH off", { lat: 51.18, lon: -115.57, country: "ca" }, w),
  );
  assert.deepEqual(isoSpans(r.open), ["2027-06-30T14:00Z..2027-06-30T23:00Z"]);
});

test("sunrise/sunset uses the POI's coordinates, not the 06:00/18:00 fallback", needsLib, () => {
  const w = win("2027-06-12T06:00Z", "2027-06-13T06:00Z");
  const r = withTz("America/Denver", () => expandOne(OH!, "Mo-Su sunrise-sunset", denver, w));
  assert.equal(r.open.length, 1);
  const [a, b] = r.open[0];
  // Denver mid-June: sunrise ≈ 05:31 MDT (11:31Z), sunset ≈ 20:28 MDT (02:28Z).
  assert.ok(Math.abs(a - min("2027-06-12T11:31Z")) <= 3, iso(a));
  assert.ok(Math.abs(b - min("2027-06-13T02:28Z")) <= 3, iso(b));
});

test("'unknown' rules become openUnknown spans; seasons and 'off' work", needsLib, () => {
  const w = win("2027-06-11T06:00Z", "2027-06-14T06:00Z"); // Fri..Sun
  const r = withTz("America/Denver", () => expandOne(OH!, 'Mo-Fr 08:00-17:00; Sa unknown "call ahead"', denver, w));
  assert.deepEqual(isoSpans(r.open), ["2027-06-11T14:00Z..2027-06-11T23:00Z"]);
  assert.deepEqual(isoSpans(r.openUnknown), ["2027-06-12T06:00Z..2027-06-13T06:00Z"]);

  const fall = win("2027-09-30T06:00Z", "2027-10-02T06:00Z");
  const s = withTz("America/Denver", () => expandOne(OH!, "May-Sep 07:00-19:00; Oct-Apr off", denver, fall));
  assert.deepEqual(isoSpans(s.open), ["2027-09-30T13:00Z..2027-10-01T01:00Z"]);

  const off = withTz("America/Denver", () => expandOne(OH!, "off", denver, fall));
  assert.deepEqual(off, { open: [], openUnknown: [] });
});

test("24/7 spans the whole window", needsLib, () => {
  const w = win("2027-06-11T00:00Z", "2027-06-20T00:00Z");
  const r = withTz("America/Denver", () => expandOne(OH!, "24/7", denver, w));
  assert.deepEqual(r.open, [[w.start, w.end]]);
});

function poi(id: string, hours: string | null, tz = "America/Denver", lat = 39.74, lon = -104.99): Poi {
  return {
    id, name: id, category: "food", lat, lon, routeMile: 0, detourM: 0, tz, hours,
    hoursSource: hours ? "osm" : null, hoursVerifiedAt: null, notes: null, lastStatus: null,
  };
}

test("expandAll fills every POI, reports failures as Unknown and restores TZ", needsLib, () => {
  const pois = [
    poi("a", "Mo-Su 08:00-17:00"),
    poi("b", null),
    poi("c", "Mo-Su 08:00-17:00; PH off", "Europe/Berlin", 52.5, 13.4), // no country for our map → fails
    poi("d", "Mo-Su 08:00-17:00", "America/Edmonton", 51.18, -115.57),
  ];
  const saved = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  try {
    const r = expandAll(OH!, pois, win("2027-06-15T00:00Z", "2027-06-16T00:00Z"));
    assert.equal(process.env.TZ, "Asia/Tokyo");
    assert.equal(new Date(0).getHours(), 9, "process zone restored");
    assert.equal(r.expanded, 2);
    assert.equal(r.noHours, 1);
    assert.deepEqual(r.failed.map((f) => f.id), ["c"]);
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
  assert.deepEqual(isoSpans(pois[0].open!), ["2027-06-15T14:00Z..2027-06-15T23:00Z"]);
  assert.equal(pois[1].open, null);
  assert.equal(pois[2].open, null);
  assert.deepEqual(isoSpans(pois[3].open!), ["2027-06-15T14:00Z..2027-06-15T23:00Z"]);
});
