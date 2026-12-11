import { ElevationProfile, EtaEngine } from "./eta.ts";
import { zonedParts } from "./hours.ts";
import { StatusEvaluator } from "./status.ts";
import {
  METERS_PER_MILE,
  type AheadLine,
  type Category,
  type CategorySummary,
  type PaceEstimate,
  type PlannedStop,
  type PoiStatus,
  type ResupplyOutlook,
  type RoutePoi,
  type SummaryLine,
} from "./types.ts";

const SAME_PASS_MILES = 1.0;
const KIND_ORDER: readonly Category[] = ["food", "water", "lodging", "bike"];

export function isOpenOrTight(status: PoiStatus): boolean {
  return status.state === "OPEN" || status.state === "TIGHT";
}

function isSamePlaceSamePass(a: RoutePoi, b: RoutePoi): boolean {
  return a.baseId === b.baseId && Math.abs(a.routeMile - b.routeMile) < SAME_PASS_MILES;
}

/**
 * Ties ETA and status evaluation together over a route's POIs.
 * Mirrors `karoo/core/status/ResupplyPlanner.kt`.
 */
export class ResupplyPlanner {
  private readonly etaEngine: EtaEngine;
  private readonly statusEvaluator: StatusEvaluator;

  constructor(etaEngine: EtaEngine, statusEvaluator: StatusEvaluator) {
    this.etaEngine = etaEngine;
    this.statusEvaluator = statusEvaluator;
  }

  upcoming(
    pois: readonly RoutePoi[],
    nowMs: number,
    currentRouteM: number,
    pace: PaceEstimate,
    profile?: ElevationProfile | null,
    plannedStops: readonly PlannedStop[] = [],
  ): PoiStatus[] {
    const ahead = pois
      .filter((p) => p.routeM >= currentRouteM)
      .sort((a, b) => a.routeMile - b.routeMile || a.id.localeCompare(b.id));
    return ahead.map((poi) => {
      const etaMs = this.etaEngine.etaToPoi(nowMs, currentRouteM, poi, pace, profile, plannedStops);
      return this.statusEvaluator.evaluate(poi, etaMs);
    });
  }

  outlook(statuses: readonly PoiStatus[], category: Category): ResupplyOutlook {
    const inCategory = statuses.filter((s) => s.poi.category === category);
    const nearest = inCategory[0] ?? null;
    const nextOpen = inCategory.find(isOpenOrTight) ?? null;
    let ifClosed: PoiStatus | null = null;
    if (nextOpen) {
      ifClosed =
        inCategory.find(
          (c) =>
            isOpenOrTight(c) &&
            c.poi.routeMile > nextOpen.poi.routeMile &&
            !isSamePlaceSamePass(c.poi, nextOpen.poi),
        ) ?? null;
    }
    return { category, nearest, nextOpen, ifClosed };
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Turns `ResupplyOutlook`s and `PoiStatus` lists into display lines.
 * Mirrors `karoo/core/status/ResupplySummary.kt`.
 */
export const ResupplySummary = {
  MAX_NAME: 26,

  category(
    label: string,
    outlook: ResupplyOutlook,
    currentRouteM: number,
    nowMs: number,
    imperial: boolean,
  ): CategorySummary {
    const nearest = outlook.nearest ? ResupplySummary.line(outlook.nearest, currentRouteM, nowMs, imperial) : null;
    const nextOpen =
      outlook.nextOpen && outlook.nextOpen.poi.id !== outlook.nearest?.poi.id
        ? ResupplySummary.line(outlook.nextOpen, currentRouteM, nowMs, imperial)
        : null;
    const ifClosed = outlook.ifClosed ? ResupplySummary.line(outlook.ifClosed, currentRouteM, nowMs, imperial) : null;
    return { label, nearest, nextOpen, ifClosed };
  },

  ahead(
    statuses: readonly PoiStatus[],
    currentRouteM: number,
    nowMs: number,
    imperial: boolean,
    max = 50,
  ): AheadLine[] {
    const groups: PoiStatus[][] = [];
    const sorted = [...statuses].sort((a, b) => a.poi.routeMile - b.poi.routeMile);
    for (const st of sorted) {
      const existing = groups.find((g) => isSamePlaceSamePass(g[0].poi, st.poi));
      if (existing) {
        existing.push(st);
      } else if (groups.length < max) {
        groups.push([st]);
      }
    }

    return groups.map((g) => {
      // Prefer food/lodging/bike over water as the headline row when a place serves multiple.
      const main = g.reduce((best, cur) => {
        const bestRank = best.poi.category === "water" ? 1 : 0;
        const curRank = cur.poi.category === "water" ? 1 : 0;
        return curRank < bestRank ? cur : best;
      });
      const l = ResupplySummary.line(main, currentRouteM, nowMs, imperial);
      const kinds = [...new Set(g.map((x) => x.poi.category))]
        .sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b))
        .map((k) => k.toUpperCase())
        .join(" ");

      const town = main.poi.town ?? g.find((x) => x.poi.town)?.poi.town ?? null;

      return {
        kinds,
        name: l.name,
        town,
        distance: l.distance,
        inTime: ResupplySummary.duration(main.etaMs - nowMs),
        eta: l.eta,
        state: l.state,
        stateLabel: l.stateLabel,
        detail: l.detail,
        poiId: main.poi.id,
        lat: main.poi.lat,
        lon: main.poi.lon,
        routeM: main.poi.routeM,
        detourM: main.poi.detourM,
        category: main.poi.category,
        fullName: main.poi.name,
        status: main,
      };
    });
  },

  line(s: PoiStatus, currentRouteM: number, nowMs: number, imperial: boolean): SummaryLine {
    const aheadM = Math.max(0, s.poi.routeM - currentRouteM) + s.poi.detourM;
    const stateLabel =
      s.state === "OPEN" ? "OPEN" : s.state === "TIGHT" ? "TIGHT" : s.state === "CLOSED" ? "CLOSED" : "?";

    let detail = "";
    if (s.state === "OPEN" || s.state === "TIGHT") {
      detail = s.closesAtMs !== null ? `till ${ResupplySummary.time(s.closesAtMs, s.etaMs, s.poi.tz)}` : "";
    } else if (s.state === "CLOSED") {
      detail = s.opensAtMs !== null ? `opens ${ResupplySummary.time(s.opensAtMs, s.etaMs, s.poi.tz)}` : "";
    } else {
      detail = s.poi.hours === null ? "no hours" : "";
    }

    return {
      name: ResupplySummary.trimName(s.poi.name),
      town: s.poi.town ?? null,
      distance: ResupplySummary.distance(aheadM, imperial),
      eta: ResupplySummary.time(s.etaMs, nowMs, s.poi.tz),
      state: s.state,
      stateLabel,
      detail,
    };
  },

  distance(m: number, imperial: boolean): string {
    const v = imperial ? m / METERS_PER_MILE : m / 1000;
    const unit = imperial ? "mi" : "km";
    return v < 10 ? `${v.toFixed(1)} ${unit}` : `${Math.round(v)} ${unit}`;
  },

  /** "HH:mm" when `tMs` is on the same calendar date as `refMs` in `tz`, else "EEE HH:mm". */
  time(tMs: number, refMs: number, tz: string): string {
    const t = zonedParts(tz, tMs);
    const ref = zonedParts(tz, refMs);
    const hm = `${pad2(t.hour)}:${pad2(t.minute)}`;
    return t.dateStr === ref.dateStr ? hm : `${t.weekday} ${hm}`;
  },

  trimName(name: string): string {
    if (name.length <= ResupplySummary.MAX_NAME) return name;
    return `${name.slice(0, ResupplySummary.MAX_NAME - 1).trimEnd()}…`;
  },

  duration(ms: number): string {
    const mins = Math.max(0, Math.floor(ms / 60_000));
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}h ${m}m`;
  },
};
