// Re-export pure TypeScript modules from tools/prep/src without modifying tools/prep.
export { parseGpx, type Gpx, type GpxPoint, type GpxWaypoint } from "../../../tools/prep/src/gpx.ts";
export { haversineM, M_PER_MILE, M_PER_DEG_LAT, nearestOnSegment, simplifyIndices, type LatLon } from "../../../tools/prep/src/geo.ts";
export { buildRoute, pointAtAlong, SegmentIndex, type Route } from "../../../tools/prep/src/route.ts";
export { classify, type Classified } from "../../../tools/prep/src/classify.ts";
export { buildRouteData, MAX_PASSES, PASS_GAP_M, type BuildReport, type BuildResult } from "../../../tools/prep/src/build.ts";
export {
  cellOf,
  cellsInBox,
  cellsNearRoute,
  fromRecord,
  nearRoute,
  TILE_DEG,
  TILE_FORMAT,
  tzFromRecords,
  type TileIndex,
  type TileRecord,
} from "../../../tools/prep/src/tiles.ts";
export type { Category, HoursSource, Poi, RouteData } from "../../../tools/prep/src/schema.ts";
export type { OsmElement } from "../../../tools/prep/src/overpass.ts";
export { countryForTz, wallToUtcMs, zoneOffsetMin } from "../../../tools/prep/src/hours-expand.ts";
