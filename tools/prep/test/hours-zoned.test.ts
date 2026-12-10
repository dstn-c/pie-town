import assert from "node:assert/strict";
import { test } from "node:test";
import { loadOpeningHours } from "../src/deps.ts";
import { countryForTz, expandOne, expandOneZoned, raceWindow, wallToUtcMs, zoneOffsetMin } from "../src/hours-expand.ts";

const OH = await loadOpeningHours();

function both(hours: string, tz: string, start: string, days: number) {
  const w = raceWindow(start, days);
  const where = { lat: 40.5, lon: -105.1, country: countryForTz(tz) };
  const saved = process.env.TZ;
  process.env.TZ = tz;
  const a = expandOne(OH, hours, where, w);
  process.env.TZ = "UTC";
  const b = expandOneZoned(OH, hours, { ...where, tz }, w);
  process.env.TZ = saved;
  return { a, b };
}

test("zoneOffsetMin and wallToUtcMs across DST", () => {
  assert.equal(zoneOffsetMin("America/Denver", Date.UTC(2027, 0, 15)), -420);
  assert.equal(zoneOffsetMin("America/Denver", Date.UTC(2027, 6, 15)), -360);
  assert.equal(zoneOffsetMin("America/Phoenix", Date.UTC(2027, 6, 15)), -420);
  // 2027-03-14 08:00 local Denver (after the 02:00 jump) = 14:00Z.
  assert.equal(wallToUtcMs("America/Denver", Date.UTC(2027, 2, 14, 8)), Date.UTC(2027, 2, 14, 14));
  // 2027-11-07 08:00 local Denver (after falling back) = 15:00Z.
  assert.equal(wallToUtcMs("America/Denver", Date.UTC(2027, 10, 7, 8)), Date.UTC(2027, 10, 7, 15));
});

for (const [hours, tz, start, days] of [
  ["Mo-Su 06:30-21:00", "America/Denver", "2027-03-10", 8],      // spring forward
  ["Mo-Fr 08:00-17:00; Sa 09:00-12:00", "America/Denver", "2027-11-03", 8], // fall back
  ["Mo-Su 05:00-00:00", "America/Edmonton", "2027-06-11", 10],    // closes at midnight
  ["Fr-Sa 18:00-02:00", "America/Vancouver", "2027-06-11", 10],   // past midnight
  ["24/7", "America/Phoenix", "2027-03-10", 8],                   // no DST
  ["Mo-Sa 07:00-19:00; PH off", "America/Denver", "2027-07-01", 7], // Independence Day
  ["Mo-Su 07:00-20:00 \"call ahead\"; We off", "America/Denver", "2027-06-11", 7],
] as Array<[string, string, string, number]>) {
  test(`expandOneZoned matches expandOne: ${hours} (${tz}, ${start})`, () => {
    const { a, b } = both(hours, tz, start, days);
    assert.deepEqual(b, a);
  });
}

test("sun-relative hours are unknown in the zone-free path", () => {
  process.env.TZ = "UTC";
  const w = raceWindow("2027-06-11", 2);
  const r = expandOneZoned(OH, "sunrise-sunset", { lat: 40.5, lon: -105.1, tz: "America/Denver", country: "us" }, w);
  assert.deepEqual(r, { open: [], openUnknown: [[w.start, w.end]] });
});
