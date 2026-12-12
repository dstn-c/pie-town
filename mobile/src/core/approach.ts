import { ResupplySummary } from "./planner.ts";
import type { AheadLine, OpenState } from "./types.ts";

export interface ApproachDistanceOption {
  valueM: number;
  imperialLabel: string;
  metricLabel: string;
}

export const APPROACH_DISTANCE_OPTIONS: readonly ApproachDistanceOption[] = [
  { valueM: 0, imperialLabel: "Off", metricLabel: "Off" },
  { valueM: 4828, imperialLabel: "3 mi", metricLabel: "5 km" },
  { valueM: 8047, imperialLabel: "5 mi", metricLabel: "8 km" },
  { valueM: 16093, imperialLabel: "10 mi", metricLabel: "15 km" },
];

export function getApproachDistanceOptions(imperial: boolean): Array<{ label: string; value: number }> {
  return APPROACH_DISTANCE_OPTIONS.map((opt) => ({
    label: imperial ? opt.imperialLabel : opt.metricLabel,
    value: opt.valueM,
  }));
}

export interface ApproachAlert {
  poiId: string;
  title: string;
  body: string;
  status: OpenState;
}

const MAX_TITLE_LEN = 42;
const MAX_ALERTS_PER_TICK = 2;
const REWIND_HYSTERESIS_M = 3000;

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatTitle(line: AheadLine): string {
  const baseName = (line.fullName || line.name).trim();
  const town = line.town?.trim() ?? "";

  if (town && !baseName.toLowerCase().includes(town.toLowerCase())) {
    const withTown = `${baseName} (${town})`;
    if (withTown.length <= MAX_TITLE_LEN) {
      return withTown;
    }
  }
  return truncate(baseName, MAX_TITLE_LEN);
}

function formatStatusSegment(line: AheadLine): string {
  const detail = line.detail.trim();
  const eta = line.eta.trim();
  const etaSuffix = eta ? ` (ETA ${eta})` : "";

  switch (line.state) {
    case "OPEN":
      return detail ? `OPEN ${detail}${etaSuffix}` : `OPEN${etaSuffix}`;
    case "TIGHT": {
      const tightDetail = detail.startsWith("till ") ? `closes ${detail.slice(5)}` : detail;
      return tightDetail ? `TIGHT ${tightDetail}${etaSuffix}` : `TIGHT${etaSuffix}`;
    }
    case "CLOSED":
      if (detail) return `CLOSED (${detail})`;
      return `CLOSED${etaSuffix}`;
    case "UNKNOWN":
    default:
      return detail ? `? ${detail}${etaSuffix}` : `?${etaSuffix}`;
  }
}

/**
 * Formats an upcoming stop into a compact title/body pair designed for small
 * bike-computer & smartwatch Bluetooth notification banners (COROS DURA, Wahoo, Garmin).
 */
export function formatApproachAlert(line: AheadLine, imperial: boolean): ApproachAlert {
  const distance = line.distance.trim() || ResupplySummary.distance(Math.max(0, line.detourM), imperial);
  return {
    poiId: line.poiId,
    title: formatTitle(line),
    body: `${distance} · ${formatStatusSegment(line)}`,
    status: line.state,
  };
}

function isPrimaryResupply(line: AheadLine): boolean {
  if (line.category === "food" || line.category === "water") return true;
  const kinds = line.kinds.toUpperCase();
  return kinds.includes("FOOD") || kinds.includes("WATER");
}

function categoryTieBreak(line: AheadLine): number {
  if (line.category === "food" || line.kinds.toUpperCase().includes("FOOD")) return 0;
  if (line.category === "water" || line.kinds.toUpperCase().includes("WATER")) return 1;
  return 2;
}

/**
 * Selects newly-approached stops within `thresholdM` ahead of `currentRouteM`.
 *
 * - Returns `[]` when `thresholdM <= 0`.
 * - Prunes `notifiedIds` if the rider rewinds more than `thresholdM + 3000` m
 *   behind a previously-notified stop so re-riding works cleanly.
 * - Caps alerts at 2 per tick (prioritizing `food` & `water` stops first) and
 *   marks returned `poiId`s in `notifiedIds`.
 */
export function selectApproachAlerts(
  aheadLines: readonly AheadLine[],
  currentRouteM: number,
  thresholdM: number,
  notifiedIds: Set<string>,
  imperial: boolean,
): ApproachAlert[] {
  if (thresholdM <= 0) return [];

  const rewindResetM = thresholdM + REWIND_HYSTERESIS_M;
  const candidates: AheadLine[] = [];

  for (const line of aheadLines) {
    const aheadM = line.routeM - currentRouteM;
    if (aheadM > rewindResetM && notifiedIds.has(line.poiId)) {
      notifiedIds.delete(line.poiId);
      continue;
    }
    if (aheadM > 0 && aheadM <= thresholdM && !notifiedIds.has(line.poiId)) {
      candidates.push(line);
    }
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => {
    const primaryDiff = (isPrimaryResupply(a) ? 0 : 1) - (isPrimaryResupply(b) ? 0 : 1);
    if (primaryDiff !== 0) return primaryDiff;
    const distDiff = a.routeM - b.routeM;
    if (distDiff !== 0) return distDiff;
    const catDiff = categoryTieBreak(a) - categoryTieBreak(b);
    if (catDiff !== 0) return catDiff;
    return a.poiId.localeCompare(b.poiId);
  });

  const selected = candidates.slice(0, MAX_ALERTS_PER_TICK);
  for (const line of selected) {
    notifiedIds.add(line.poiId);
  }
  return selected.map((line) => formatApproachAlert(line, imperial));
}
