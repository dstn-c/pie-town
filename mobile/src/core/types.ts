import type { Category, HoursSource, Poi } from "../prep/index.ts";

export type { Category, HoursSource, Poi };

export const METERS_PER_MILE = 1609.344;

export interface RoutePoi extends Poi {
  /** Base physical place id without any `#category` or `#pN` suffix. */
  baseId: string;
  /** Distance along route in meters (`routeMile * METERS_PER_MILE`). */
  routeM: number;
  /** Optional contact info extracted from OSM tags or overrides. */
  phone?: string | null;
  website?: string | null;
  town?: string | null;
}

export function toRoutePoi(poi: Poi, extras?: { phone?: string | null; website?: string | null; town?: string | null }): RoutePoi {
  const hash = poi.id.indexOf("#");
  return {
    ...poi,
    baseId: hash >= 0 ? poi.id.slice(0, hash) : poi.id,
    routeM: poi.routeMile * METERS_PER_MILE,
    phone: extras?.phone !== undefined ? extras.phone : (poi.phone ?? null),
    website: extras?.website ?? null,
    town: extras?.town ?? null,
  };
}

export interface PositionSample {
  /** UTC epoch milliseconds. */
  timestampMs: number;
  /** Distance along the loaded route in meters. */
  distanceAlongRouteM: number;
  /** Elevation in meters. */
  elevationM: number;
  /** Whether the rider is moving (above auto-pause speed). */
  isMoving: boolean;
}

export interface PlannedStop {
  routeM: number;
  durationMs: number;
  label?: string;
}

export interface EtaConfig {
  paceWindowMs: number;
  minMovingTimeForPaceMs: number;
  maxSampleGapMs: number;
  defaultFlatSpeedMps: number;
  climbRateMPerHour: number;
  gainNoiseThresholdM: number;
  minFlatTimeFraction: number;
  minFlatSpeedMps: number;
  maxFlatSpeedMps: number;
}

export type PaceSource = "rolling" | "default";

export interface PaceEstimate {
  flatSpeedMps: number;
  source: PaceSource;
  movingTimeMs: number;
  observedSpeedMps: number | null;
}

export type OpenState = "OPEN" | "TIGHT" | "CLOSED" | "UNKNOWN";

export type ConfidenceLevel = "HIGH" | "MEDIUM" | "LOW" | "NONE";

export interface Confidence {
  score: number;
  level: ConfidenceLevel;
}

export interface PoiStatus {
  poi: RoutePoi;
  etaMs: number;
  state: OpenState;
  closesAtMs: number | null;
  opensAtMs: number | null;
  confidence: Confidence;
  comment: string | null;
}

export interface ResupplyOutlook {
  category: Category;
  nearest: PoiStatus | null;
  nextOpen: PoiStatus | null;
  ifClosed: PoiStatus | null;
}

export interface SummaryLine {
  name: string;
  town?: string | null;
  distance: string;
  eta: string;
  state: OpenState;
  stateLabel: string;
  detail: string;
}

export interface CategorySummary {
  label: string;
  nearest: SummaryLine | null;
  nextOpen: SummaryLine | null;
  ifClosed: SummaryLine | null;
}

export interface AheadLine {
  kinds: string;
  name: string;
  town?: string | null;
  distance: string;
  inTime: string;
  eta: string;
  state: OpenState;
  stateLabel: string;
  detail: string;
  poiId: string;
  lat: number;
  lon: number;
  routeM: number;
  detourM: number;
  category: Category;
  fullName: string;
  status: PoiStatus;
}

export interface StopFix {
  id: string;
  name: string;
  category: string;
  lat: number;
  lon: number;
  tz: string;
  hours: string | null;
  hoursSource: string | null;
  hoursVerifiedAt: string | null;
  notes: string | null;
  phone?: string | null;
  closed: boolean;
  updatedAt?: string;
}
