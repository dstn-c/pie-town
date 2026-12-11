import { PASS_GAP_M, SegmentIndex, type LatLon, type Route } from "../prep/index.ts";

export interface PositionUpdate {
  /** Current distance along the route in meters (held if off route). */
  alongM: number;
  /** Distance from GPS fix to nearest point on the route, in meters. */
  offRouteM: number;
  /** True when the fix is within `onRouteThresholdM` of the route. */
  onRoute: boolean;
}

/**
 * Snaps phone GPS coordinates to `route` with off-route hold and out-and-back pass continuity.
 * Replaces Karoo's `RouteDistanceTracker` (which relied on Karoo's `DISTANCE_TO_DESTINATION`).
 */
export class RoutePositionTracker {
  readonly route: Route;
  readonly onRouteThresholdM: number;
  readonly searchRadiusM: number;
  private readonly index: SegmentIndex;
  private lastAlongM: number | null = null;

  constructor(route: Route, onRouteThresholdM = 150, searchRadiusM = 1000) {
    this.route = route;
    this.onRouteThresholdM = onRouteThresholdM;
    this.searchRadiusM = searchRadiusM;
    this.index = new SegmentIndex(route);
  }

  get currentAlongM(): number | null {
    return this.lastAlongM;
  }

  setManualAlongM(alongM: number) {
    this.lastAlongM = Math.max(0, Math.min(this.route.lengthM, alongM));
  }

  reset() {
    this.lastAlongM = null;
  }

  update(pos: LatLon): PositionUpdate | null {
    const passes = this.index.snap(pos, this.searchRadiusM, PASS_GAP_M);
    if (passes.length === 0) {
      return this.lastAlongM === null
        ? null
        : { alongM: this.lastAlongM, offRouteM: this.searchRadiusM, onRoute: false };
    }

    // Pick pass: if we already have progress along the route, prefer a pass near or slightly
    // ahead of `lastAlongM` (within ~25 km) so out-and-back intersections don't jump backward.
    let chosen = passes[0];
    if (this.lastAlongM !== null && passes.length > 1) {
      const last = this.lastAlongM;
      chosen = passes.reduce((best, cur) => {
        const bestScore = passScore(best.distM, best.alongM, last);
        const curScore = passScore(cur.distM, cur.alongM, last);
        return curScore < bestScore ? cur : best;
      });
    }

    const onRoute = chosen.distM <= this.onRouteThresholdM;
    if (onRoute) {
      this.lastAlongM = chosen.alongM;
    }

    return {
      alongM: this.lastAlongM ?? chosen.alongM,
      offRouteM: chosen.distM,
      onRoute,
    };
  }
}

function passScore(distM: number, alongM: number, lastAlongM: number): number {
  const delta = alongM - lastAlongM;
  // Penalize large backward jumps or far-ahead passes on self-intersecting routes.
  const backwardPenalty = delta < -500 ? Math.abs(delta) * 0.25 : 0;
  const jumpPenalty = Math.abs(delta) > 25_000 ? Math.abs(delta) * 0.1 : 0;
  return distM + backwardPenalty + jumpPenalty;
}
