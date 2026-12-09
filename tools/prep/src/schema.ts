// Route data JSON, as specified in docs/PLAN.md §6.
// Change this only together with a Decisions log entry.

export type Category = "food" | "water" | "lodging" | "bike";

export type HoursSource = "osm" | "phone_call" | "rider_report" | "community_sheet";

export interface Poi {
  /** `osm:<type>/<id>`, plus `#<category>` when one OSM element yields several
   *  categories, plus `#p<n>` for the n-th pass (n ≥ 2) of an out-and-back. */
  id: string;
  name: string;
  category: Category;
  lat: number;
  lon: number;
  routeMile: number;
  detourM: number;
  tz: string;
  hours: string | null;
  hoursSource: HoursSource | null;
  hoursVerifiedAt: string | null;
  notes: string | null;
  lastStatus: null;
}

export interface RouteData {
  routeId: string;
  version: number;
  generatedAt: string;
  timezoneStrategy: "per-poi";
  pois: Poi[];
}
