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
  phone?: string | null;
  lastStatus: null;
  /** Open spans `[start, end)` in UTC epoch minutes inside `RouteData.hoursWindow`.
   *  Present only when the route has a window; null = no hours or not evaluable (Unknown). */
  open?: Array<[number, number]> | null;
  /** Spans the hours mark as unknown (e.g. `unknown "call ahead"`). They win over `open`. */
  openUnknown?: Array<[number, number]> | null;
}

export interface RouteData {
  routeId: string;
  version: number;
  generatedAt: string;
  timezoneStrategy: "per-poi";
  /** `[start, end)` in UTC epoch minutes that `open`/`openUnknown` cover; outside it → Unknown.
   *  Absent when the prep ran without `--race-start`. */
  hoursWindow?: [number, number];
  /** Absolute https URL of this route's `latest.json`; the Karoo checks it for newer versions.
   *  Absent unless the prep ran with `--update-base`. */
  updateUrl?: string;
  pois: Poi[];
}
