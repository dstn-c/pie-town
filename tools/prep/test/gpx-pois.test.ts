import assert from "node:assert/strict";
import { test } from "node:test";
import { parseGpx } from "../src/gpx.ts";
import { splitDesc, waypointRows } from "../src/gpx-pois.ts";

// Shaped like a RideWithGPS "POIs as waypoints" export (Sarah Swallow's Tour Divide set).
const GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="http://ridewithgps.com/" xmlns="http://www.topografix.com/GPX/1/1">
  <wpt lat="41.6732" lon="-107.9802"><name>Jerry's Place</name><cmt>food</cmt><desc>Sunday &amp; Monday: 7-2 Tuesday - Saturday: 5:30 - 7</desc><sym>Dot</sym><type>food</type></wpt>
  <wpt lat="39.0" lon="-105.8"><name>Hartsel Ranch</name><cmt>lodging</cmt><desc>+13367065923</desc><sym>Dot</sym><type>shelter</type></wpt>
  <wpt lat="41.2" lon="-107.1"><name>Savery Creek</name><cmt>water</cmt><desc>Water</desc><sym>Dot</sym><type>water</type></wpt>
  <wpt lat="41.8" lon="-107.2"><name>Loves Travel Stop</name><cmt>gas</cmt><sym>Dot</sym><type>service</type></wpt>
  <wpt lat="41.8" lon="-107.2"><name>ATM</name><cmt>atm</cmt><sym>Dot</sym><type>service</type></wpt>
  <wpt lat="32.8" lon="-108.3"><name>Silver City Cycles</name><cmt>bike_shop</cmt><desc>Open weekdays 9am-5pm | ph: 575-388-5939</desc><sym>Dot</sym><type>gear</type></wpt>
  <wpt lat="40.0" lon="-106.0"><name>Lynx Pass</name><cmt>summit</cmt><sym>Dot</sym><type>summit</type></wpt>
  <wpt lat="40.1" lon="-106.1"><name>Camp</name><cmt>camping</cmt><desc>primitive camp, no potable water</desc><sym>Dot</sym><type>campsite</type></wpt>
  <wpt lat="40.2" lon="-106.2"><name>Mystery</name><cmt>helipad</cmt><type>weird</type></wpt>
  <trk><trkseg><trkpt lat="40" lon="-106"/><trkpt lat="40.1" lon="-106"/></trkseg></trk>
</gpx>`;

test("parseGpx keeps waypoint cmt and desc", () => {
  const w = parseGpx(GPX).waypoints[0];
  assert.equal(w.cmt, "food");
  assert.equal(w.desc, "Sunday & Monday: 7-2 Tuesday - Saturday: 5:30 - 7");
});

test("splitDesc pulls out a phone number and tidies the rest", () => {
  assert.deepEqual(splitDesc("Open daily: 7am-11pm | Ph: 575-538-2222"), { phone: "575-538-2222", text: "Open daily: 7am-11pm" });
  assert.deepEqual(splitDesc("(406) 782-0020 | 11 am - 9 pm"), { phone: "(406) 782-0020", text: "11 am - 9 pm" });
  assert.deepEqual(splitDesc("Echo Lake Cafe 406.837.1000 |  | Breakfast 6:30 a.m. - 2:30 pm"), {
    phone: "406.837.1000",
    text: "Echo Lake Cafe; Breakfast 6:30 a.m. - 2:30 pm",
  });
  assert.deepEqual(splitDesc("+13367065923"), { phone: "+13367065923", text: "" });
  assert.deepEqual(splitDesc(null), { phone: "", text: "" });
});

test("waypointRows maps RWGPS kinds to categories and skips non-resupply", () => {
  const { rows, skipped } = waypointRows(parseGpx(GPX).waypoints, "Swallow");
  assert.deepEqual(
    rows.map((r) => [r.name, r.category, r.phone, r.notes]),
    [
      ["Jerry's Place", "food", "", "Swallow: Sunday & Monday: 7-2 Tuesday - Saturday: 5:30 - 7"],
      ["Hartsel Ranch", "lodging", "+13367065923", ""],
      ["Savery Creek", "water", "", ""],
      ["Loves Travel Stop", "food", "", ""],
      ["Silver City Cycles", "bike", "575-388-5939", "Swallow: Open weekdays 9am-5pm"],
    ],
  );
  assert.deepEqual(skipped, { "service/atm": 1, "summit/summit": 1, "campsite/camping": 1, "weird/helipad (unknown)": 1 });
});
