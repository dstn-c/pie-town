import { confidenceOf } from "./confidence.ts";
import { zonedParts, type HoursEvaluator } from "./hours.ts";
import type { Confidence, OpenState, PoiStatus, RoutePoi } from "./types.ts";

const NONE_CONFIDENCE: Confidence = { score: 0, level: "NONE" };

/**
 * Evaluates a POI's open/tight/closed/unknown state at ETA in the POI's own time zone.
 * Mirrors `karoo/core/status/StatusEvaluator.kt`.
 */
export class StatusEvaluator {
  private readonly hoursEvaluator: HoursEvaluator;
  readonly tightMarginMs: number;

  constructor(hoursEvaluator: HoursEvaluator, tightMarginMs = 30 * 60_000) {
    this.hoursEvaluator = hoursEvaluator;
    this.tightMarginMs = tightMarginMs;
  }

  evaluate(poi: RoutePoi, etaMs: number): PoiStatus {
    const parts = zonedParts(poi.tz, etaMs);
    if (!poi.hours || !poi.hours.trim()) {
      return this.unknown(poi, etaMs);
    }

    const res = this.hoursEvaluator.evaluate(poi, etaMs);
    if (!res) {
      return this.unknown(poi, etaMs);
    }

    const confidence = confidenceOf(poi.hoursSource, poi.hoursVerifiedAt, parts.dateStr);
    if (!res.isOpen) {
      return {
        poi,
        etaMs,
        state: "CLOSED",
        closesAtMs: null,
        opensAtMs: res.nextChangeMs,
        confidence,
        comment: res.comment,
      };
    }

    const tight = res.nextChangeMs !== null && res.nextChangeMs <= etaMs + this.tightMarginMs;
    const state: OpenState = tight ? "TIGHT" : "OPEN";
    return {
      poi,
      etaMs,
      state,
      closesAtMs: res.nextChangeMs,
      opensAtMs: null,
      confidence,
      comment: res.comment,
    };
  }

  private unknown(poi: RoutePoi, etaMs: number): PoiStatus {
    return {
      poi,
      etaMs,
      state: "UNKNOWN",
      closesAtMs: null,
      opensAtMs: null,
      confidence: NONE_CONFIDENCE,
      comment: null,
    };
  }
}
