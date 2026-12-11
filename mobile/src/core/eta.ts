import type { Route } from "../prep/index.ts";
import type { EtaConfig, PaceEstimate, PlannedStop, PositionSample, RoutePoi } from "./types.ts";

export interface ProfilePoint {
  distanceM: number;
  elevationM: number;
}

/**
 * Elevation along the route (`distanceM` from route start, meters).
 * Matches `karoo/core/eta/ElevationProfile.kt`.
 */
export class ElevationProfile {
  private readonly points: ProfilePoint[];

  constructor(points: ProfilePoint[]) {
    this.points = [...points].sort((a, b) => a.distanceM - b.distanceM);
  }

  static fromRoute(route: Route): ElevationProfile {
    const pts: ProfilePoint[] = [];
    for (let i = 0; i < route.points.length; i++) {
      const ele = route.points[i].ele;
      if (ele !== null && Number.isFinite(ele)) {
        pts.push({ distanceM: route.cumDistM[i], elevationM: ele });
      }
    }
    return new ElevationProfile(pts);
  }

  get isEmpty(): boolean {
    return this.points.length === 0;
  }

  elevationAt(distanceM: number): number {
    const pts = this.points;
    if (pts.length === 0) return 0;
    if (distanceM <= pts[0].distanceM) return pts[0].elevationM;
    if (distanceM >= pts[pts.length - 1].distanceM) return pts[pts.length - 1].elevationM;
    let lo = 0;
    let hi = pts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].distanceM <= distanceM) lo = mid;
      else hi = mid;
    }
    const a = pts[lo];
    const b = pts[hi];
    const span = b.distanceM - a.distanceM;
    if (span <= 0) return b.elevationM;
    const t = (distanceM - a.distanceM) / span;
    return a.elevationM + t * (b.elevationM - a.elevationM);
  }

  gainBetween(fromM: number, toM: number): number {
    const pts = this.points;
    if (pts.length === 0 || toM <= fromM) return 0;
    let gain = 0;
    let previous = this.elevationAt(fromM);
    for (const point of pts) {
      if (point.distanceM <= fromM) continue;
      if (point.distanceM >= toM) break;
      if (point.elevationM > previous) gain += point.elevationM - previous;
      previous = point.elevationM;
    }
    const end = this.elevationAt(toM);
    if (end > previous) gain += end - previous;
    return gain;
  }
}

export const DEFAULT_ETA_CONFIG: EtaConfig = {
  paceWindowMs: 45 * 60_000,
  minMovingTimeForPaceMs: 10 * 60_000,
  maxSampleGapMs: 2 * 60_000,
  defaultFlatSpeedMps: 4.0,
  climbRateMPerHour: 600.0,
  gainNoiseThresholdM: 3.0,
  minFlatTimeFraction: 0.3,
  minFlatSpeedMps: 1.0,
  maxFlatSpeedMps: 15.0,
};

/**
 * Rolling Naismith-style ETA engine ported from `karoo/core/eta/EtaEngine.kt`.
 */
export class EtaEngine {
  readonly config: EtaConfig;

  constructor(config: Partial<EtaConfig> = {}) {
    this.config = { ...DEFAULT_ETA_CONFIG, ...config };
  }

  estimatePace(samples: readonly PositionSample[]): PaceEstimate {
    const sorted = [...samples].sort((a, b) => a.timestampMs - b.timestampMs);
    const windowSec = this.config.paceWindowMs / 1000;
    const maxGapSec = this.config.maxSampleGapMs / 1000;

    let movingSec = 0;
    let distanceM = 0;
    const elevationDeltas: number[] = [];

    let i = sorted.length - 1;
    while (i >= 1 && movingSec < windowSec) {
      const a = sorted[i - 1];
      const b = sorted[i];
      i--;
      if (!a.isMoving || !b.isMoving) continue;
      const dt = (b.timestampMs - a.timestampMs) / 1000;
      if (dt <= 0 || dt > maxGapSec) continue;
      const dd = b.distanceAlongRouteM - a.distanceAlongRouteM;
      if (dd < 0) continue;
      movingSec += dt;
      distanceM += dd;
      elevationDeltas.push(b.elevationM - a.elevationM);
    }

    const movingTimeMs = Math.round(movingSec * 1000);
    const minMovingSec = this.config.minMovingTimeForPaceMs / 1000;
    if (movingSec < minMovingSec || distanceM <= 0) {
      return {
        flatSpeedMps: this.config.defaultFlatSpeedMps,
        source: "default",
        movingTimeMs,
        observedSpeedMps: null,
      };
    }

    elevationDeltas.reverse();
    const gainM = gainWithThreshold(elevationDeltas, this.config.gainNoiseThresholdM);
    const climbSec = (gainM / this.config.climbRateMPerHour) * 3600;
    const flatSec = Math.max(movingSec - climbSec, movingSec * this.config.minFlatTimeFraction);
    const rawSpeed = distanceM / flatSec;
    const flatSpeedMps = Math.max(this.config.minFlatSpeedMps, Math.min(this.config.maxFlatSpeedMps, rawSpeed));

    return {
      flatSpeedMps,
      source: "rolling",
      movingTimeMs,
      observedSpeedMps: distanceM / movingSec,
    };
  }

  eta(
    nowMs: number,
    currentRouteM: number,
    targetRouteM: number,
    pace: PaceEstimate,
    profile?: ElevationProfile | null,
    plannedStops: readonly PlannedStop[] = [],
    detourM = 0,
  ): number {
    if (targetRouteM <= currentRouteM) return nowMs;
    const flatSec = (targetRouteM - currentRouteM + detourM) / pace.flatSpeedMps;
    const gainM = profile ? profile.gainBetween(currentRouteM, targetRouteM) : 0;
    const climbSec = (gainM / this.config.climbRateMPerHour) * 3600;
    let stopMs = 0;
    for (const stop of plannedStops) {
      if (stop.routeM > currentRouteM && stop.routeM < targetRouteM) {
        stopMs += stop.durationMs;
      }
    }
    const travelMs = Math.round((flatSec + climbSec) * 1000);
    return nowMs + travelMs + stopMs;
  }

  etaToPoi(
    nowMs: number,
    currentRouteM: number,
    poi: RoutePoi,
    pace: PaceEstimate,
    profile?: ElevationProfile | null,
    plannedStops: readonly PlannedStop[] = [],
  ): number {
    return this.eta(nowMs, currentRouteM, poi.routeM, pace, profile, plannedStops, poi.detourM);
  }
}

export function gainWithThreshold(deltas: readonly number[], thresholdM: number): number {
  let current = 0;
  let reference = 0;
  let gain = 0;
  for (const delta of deltas) {
    current += delta;
    if (current - reference >= thresholdM) {
      gain += current - reference;
      reference = current;
    } else if (current < reference) {
      reference = current;
    }
  }
  return gain;
}
