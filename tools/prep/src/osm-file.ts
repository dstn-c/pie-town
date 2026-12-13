// Local OSM source: reads the GeoJSON Text Sequence written by
// `osmium export -f geojsonseq -a type,id` (see osm-extract.ts) and turns
// each feature into the same OsmElement shape the Overpass client returns,
// so build.ts doesn't care which source was used.
//
// A whole-state extract holds tens of thousands of POIs, so elements are
// kept only if they're within `radiusM` of the route; that keeps the
// O(n²) dedupe in build.ts cheap.

import { createReadStream } from "node:fs";
import type { LatLon } from "./geo.ts";
import type { OsmElement } from "./overpass.ts";
import type { SegmentIndex } from "./route.ts";
import { hasPoiTag } from "./tags.ts";
import { nearRoute } from "./tiles.ts";

type Position = [number, number, ...number[]];
type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "LineString" | "MultiPoint"; coordinates: Position[] }
  | { type: "Polygon" | "MultiLineString"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] };

interface Feature {
  type: "Feature";
  geometry: Geometry | null;
  properties: Record<string, unknown> | null;
}

/** Bounding-box centre, like Overpass `out center` (good enough for a shop or campground). */
export function centerOf(g: Geometry): LatLon | null {
  if (g.type === "Point") return { lat: g.coordinates[1], lon: g.coordinates[0] };
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  const visit = (c: unknown): void => {
    if (typeof (c as number[])[0] === "number") {
      const [lon, lat] = c as Position;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    } else {
      for (const x of c as unknown[]) visit(x);
    }
  };
  visit(g.coordinates);
  if (!Number.isFinite(minLat)) return null;
  return { lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2 };
}

const OSM_TYPES = new Set(["node", "way", "relation"]);

/**
 * One feature → OsmElement, or null if it has no usable id, position or POI tag.
 * osmium exports closed ways and multipolygon relations as "area" features;
 * `@type` still says way/relation and `@id` is the original OSM id.
 */
export function featureToElement(f: Feature): OsmElement | null {
  if (f?.type !== "Feature" || !f.geometry || !f.properties) return null;
  const { "@type": type, "@id": id, ...rest } = f.properties;
  if (typeof type !== "string" || !OSM_TYPES.has(type)) return null;
  const numId = Number(id);
  if (!Number.isInteger(numId)) return null;
  const tags: Record<string, string> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (!k.startsWith("@") && typeof v === "string") tags[k] = v;
  }
  if (!hasPoiTag(tags)) return null; // a node kept only because a matching way referenced it
  const pos = centerOf(f.geometry);
  if (!pos) return null;
  return type === "node"
    ? { type: "node", id: numId, lat: pos.lat, lon: pos.lon, tags }
    : { type: type as "way" | "relation", id: numId, center: pos, tags };
}

/**
 * Streams a GeoJSON Text Sequence (RFC 8142) split strictly on ASCII LF (`\n`).
 * Avoids `node:readline`, which also splits on Unicode U+2028/U+2029 inside valid JSON strings.
 */
export async function* readGeoJsonSeqLines(file: string): AsyncGenerator<string> {
  let leftover = "";
  for await (const chunk of createReadStream(file, "utf8")) {
    const text = leftover + (chunk as string);
    let start = 0;
    for (;;) {
      const nl = text.indexOf("\n", start);
      if (nl === -1) break;
      const end = nl > start && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
      yield text.slice(start, end);
      start = nl + 1;
    }
    leftover = text.slice(start);
  }
  if (leftover.length > 0) {
    yield leftover.endsWith("\r") ? leftover.slice(0, -1) : leftover;
  }
}

/** Parses one GeoJSON Text Sequence line (RFC 8142: optional leading RS). */
export function parseLine(line: string): OsmElement | null {
  const s = line.replace(/^\x1e/, "").trim();
  if (!s) return null;
  return featureToElement(JSON.parse(s) as Feature);
}

export interface OsmFileReport {
  file: string;
  features: number;
  kept: number;
}

/**
 * Reads one or more .geojsonseq files and returns the POI elements within
 * `radiusM` of the route, merged by type/id (neighbouring state extracts
 * overlap at the borders).
 */
export async function loadOsmFiles(
  files: string[],
  index: SegmentIndex,
  radiusM: number,
): Promise<{ elements: OsmElement[]; reports: OsmFileReport[] }> {
  const byKey = new Map<string, OsmElement>();
  const reports: OsmFileReport[] = [];
  for (const file of files) {
    if (!/\.geojsonseq$/i.test(file)) {
      throw new Error(`--osm ${file}: expected a .geojsonseq file from "npm run extract" (osmium export)`);
    }
    const report: OsmFileReport = { file, features: 0, kept: 0 };
    let n = 0;
    for await (const line of readGeoJsonSeqLines(file)) {
      n++;
      let el: OsmElement | null;
      try {
        el = parseLine(line);
      } catch (e) {
        throw new Error(`${file}:${n}: ${(e as Error).message}`);
      }
      if (!el) continue;
      report.features++;
      const pos = el.center ?? { lat: el.lat!, lon: el.lon! };
      if (!nearRoute(index, pos, radiusM)) continue;
      report.kept++;
      byKey.set(`${el.type}/${el.id}`, el);
    }
    reports.push(report);
  }
  return { elements: [...byKey.values()], reports };
}
