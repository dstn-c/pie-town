// GPX waypoints (e.g. a RideWithGPS export with "POIs as waypoints", like
// Sarah Swallow's Tour Divide POI set on bikepacking.com) → community rows
// for importCommunity. RWGPS puts the POI type in <type> and a finer kind in
// <cmt>; <desc> is free text that often holds a phone number and hours.

import type { GpxWaypoint } from "./gpx.ts";

export interface WaypointImport {
  rows: Array<Record<string, string>>;
  /** Waypoints left out, by "type/cmt", e.g. "summit/summit": 47. */
  skipped: Record<string, number>;
}

/** RWGPS type or cmt → community category word (see categoryOf), or null to skip. */
const KINDS: Record<string, string | null> = {
  water: "water",
  food: "food",
  coffee: "food",
  bar: "food",
  store: "food",
  convenience_store: "food",
  grocery: "food",
  gas: "food", // gas station store; the classifier does the same for OSM fuel with a shop
  shelter: "lodging",
  lodging: "lodging",
  bike_shop: "bike",
  // Dispersed and primitive camps: no hours, rarely resupply; would flood the phone list.
  campsite: null,
  camping: null,
  summit: null,
  danger: null,
  caution: null,
  info: null,
  library: null,
  first_aid: null,
  rest_area: null,
  swimming: null,
  atm: null,
  generic: null,
};

function kindOf(w: GpxWaypoint): string | null | undefined {
  const cmt = w.cmt?.trim().toLowerCase();
  const type = w.type?.trim().toLowerCase();
  // cmt is the finer kind (service/gas vs service/atm, gear/bike_shop).
  if (cmt && cmt in KINDS) return KINDS[cmt];
  if (type && type in KINDS) return KINDS[type];
  return undefined;
}

// US/Canada numbers: +13367065923, 575-538-2222, (406) 782-0020, 406.837.1000
const PHONE = /(?<![\d+])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/;

/** Splits a description into a phone number and the remaining text. */
export function splitDesc(desc: string | null): { phone: string; text: string } {
  if (!desc) return { phone: "", text: "" };
  const m = PHONE.exec(desc);
  const phone = m ? m[0].trim() : "";
  const text = (m ? desc.slice(0, m.index) + desc.slice(m.index + m[0].length) : desc)
    .replace(/\b(?:ph|phone|tel)\b\.?\s*:?/gi, "")
    .split(/\s*[\n|]\s*/)
    .map((s) => s.replace(/^[\s,;:-]+|[\s,;:-]+$/g, ""))
    .filter(Boolean)
    .join("; ");
  return { phone, text };
}

export function waypointRows(waypoints: GpxWaypoint[], label = "GPX POI"): WaypointImport {
  const rows: Array<Record<string, string>> = [];
  const skipped: Record<string, number> = {};
  for (const w of waypoints) {
    const kind = kindOf(w);
    if (!kind || !w.name) {
      const key = `${w.type ?? "-"}/${w.cmt ?? "-"}${kind === undefined ? " (unknown)" : ""}`;
      skipped[key] = (skipped[key] ?? 0) + 1;
      continue;
    }
    const { phone, text } = splitDesc(w.desc);
    // A description that only repeats the category ("Water") adds nothing.
    const useful = text && text.toLowerCase() !== kind && text.toLowerCase() !== w.cmt?.toLowerCase();
    rows.push({
      name: w.name,
      lat: String(w.lat),
      lon: String(w.lon),
      category: kind,
      phone,
      notes: useful ? `${label}: ${text}` : "",
    });
  }
  return { rows, skipped };
}
