import { ElevationProfile, EtaEngine } from "./eta.ts";
import { ResupplySummary } from "./planner.ts";
import { StatusEvaluator } from "./status.ts";
import type { OpenState, PaceEstimate, PlannedStop, PoiStatus, RoutePoi } from "./types.ts";

export interface StopUpdateAlert {
  poiId: string;
  name: string;
  routeMile: number;
  kind: "updated" | "closed" | "added";
  summary: string;
  oldState?: OpenState;
  newState: OpenState;
  etaText: string;
}

export interface DiffAheadStopUpdatesOpts {
  before: readonly RoutePoi[];
  after: readonly RoutePoi[];
  currentRouteM: number;
  nowMs: number;
  pace: PaceEstimate;
  etaEngine: EtaEngine;
  statusEvaluator: StatusEvaluator;
  profile?: ElevationProfile | null;
  plannedStops?: readonly PlannedStop[];
  imperial: boolean;
}

const PASS_SUFFIX = /#(p\d+)$/;
const MAX_NOTE_LEN = 60;
const MAX_NOTIFICATION_ITEMS = 3;

function normText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function placePassKey(poi: RoutePoi): string {
  const passMatch = poi.id.match(PASS_SUFFIX);
  const pass = passMatch ? passMatch[1] : "p1";
  const base = poi.baseId || poi.id.replace(/#.*$/, "");
  return `${base}#${pass}`;
}

function formatUpdatedSummary(
  beforePoi: RoutePoi,
  afterPoi: RoutePoi,
  oldStatus: PoiStatus,
  newStatus: PoiStatus,
  etaText: string,
): string {
  const hoursChanged = normText(beforePoi.hours) !== normText(afterPoi.hours);
  const notesChanged = normText(beforePoi.notes) !== normText(afterPoi.notes);
  const nameChanged = normText(beforePoi.name) !== normText(afterPoi.name);

  if (hoursChanged) {
    if (newStatus.state === "CLOSED") {
      if (oldStatus.state !== "CLOSED") {
        return `Now CLOSED at ${etaText} ETA`;
      }
      if (newStatus.opensAtMs !== null) {
        const opens = ResupplySummary.time(newStatus.opensAtMs, newStatus.etaMs, afterPoi.tz);
        return `Hours updated: CLOSED (opens ${opens})`;
      }
      return `Hours updated: CLOSED at ${etaText} ETA`;
    }

    if (newStatus.state === "OPEN" || newStatus.state === "TIGHT") {
      if (newStatus.closesAtMs !== null) {
        const closes = ResupplySummary.time(newStatus.closesAtMs, newStatus.etaMs, afterPoi.tz);
        return `Hours updated: ${newStatus.state} till ${closes}`;
      }
      return `Hours updated: ${newStatus.state} at ${etaText} ETA`;
    }

    return normText(afterPoi.hours) ? `Hours updated (${etaText} ETA)` : `Hours cleared (${etaText} ETA)`;
  }

  if (notesChanged) {
    const note = normText(afterPoi.notes);
    return note ? `Note: ${truncateText(note, MAX_NOTE_LEN)}` : "Notes cleared";
  }

  if (nameChanged) {
    return `Renamed from ${beforePoi.name}`;
  }

  return `Updated (${etaText} ETA)`;
}

function formatAddedSummary(poi: RoutePoi, status: PoiStatus, etaText: string): string {
  if (status.state === "OPEN" || status.state === "TIGHT") {
    if (status.closesAtMs !== null) {
      const closes = ResupplySummary.time(status.closesAtMs, status.etaMs, poi.tz);
      return `Added stop: ${status.state} till ${closes}`;
    }
    return `Added stop: ${status.state} at ${etaText} ETA`;
  }
  if (status.state === "CLOSED") {
    return `Added stop: CLOSED at ${etaText} ETA`;
  }
  const note = normText(poi.notes);
  return note ? `Added stop (${etaText} ETA): ${truncateText(note, MAX_NOTE_LEN)}` : `Added stop at ${etaText} ETA`;
}

function candidateRank(poi: RoutePoi, alert: StopUpdateAlert): number {
  const categoryScore = poi.category === "water" ? 0 : 2;
  const stateScore = alert.newState === "UNKNOWN" ? 0 : 1;
  return categoryScore + stateScore;
}

/**
 * Computes concise rider-facing alerts for stops at or ahead of `currentRouteM`
 * that were closed/removed, updated (`hours`, `notes`, or `name`), or newly added.
 */
export function diffAheadStopUpdates(opts: DiffAheadStopUpdatesOpts): StopUpdateAlert[] {
  const {
    before,
    after,
    currentRouteM,
    nowMs,
    pace,
    etaEngine,
    statusEvaluator,
    profile = null,
    plannedStops = [],
  } = opts;

  const beforeById = new Map<string, RoutePoi>();
  for (const poi of before) {
    beforeById.set(poi.id, poi);
  }

  const afterById = new Map<string, RoutePoi>();
  for (const poi of after) {
    afterById.set(poi.id, poi);
  }

  const deduped = new Map<string, { rank: number; alert: StopUpdateAlert }>();

  const record = (poi: RoutePoi, alert: StopUpdateAlert) => {
    const key = placePassKey(poi);
    const rank = candidateRank(poi, alert);
    const existing = deduped.get(key);
    if (!existing || rank > existing.rank) {
      deduped.set(key, { rank, alert });
    }
  };

  for (const afterPoi of after) {
    if (afterPoi.routeM < currentRouteM) continue;

    const etaMs = etaEngine.etaToPoi(nowMs, currentRouteM, afterPoi, pace, profile, plannedStops);
    const etaText = ResupplySummary.time(etaMs, nowMs, afterPoi.tz);
    const newStatus = statusEvaluator.evaluate(afterPoi, etaMs);
    const beforePoi = beforeById.get(afterPoi.id);

    if (!beforePoi) {
      record(afterPoi, {
        poiId: afterPoi.id,
        name: afterPoi.name,
        routeMile: afterPoi.routeMile,
        kind: "added",
        summary: formatAddedSummary(afterPoi, newStatus, etaText),
        newState: newStatus.state,
        etaText,
      });
      continue;
    }

    const changed =
      normText(beforePoi.hours) !== normText(afterPoi.hours) ||
      normText(beforePoi.notes) !== normText(afterPoi.notes) ||
      normText(beforePoi.name) !== normText(afterPoi.name);

    if (!changed) continue;

    const oldEtaMs = etaEngine.etaToPoi(nowMs, currentRouteM, beforePoi, pace, profile, plannedStops);
    const oldStatus = statusEvaluator.evaluate(beforePoi, oldEtaMs);

    record(afterPoi, {
      poiId: afterPoi.id,
      name: afterPoi.name,
      routeMile: afterPoi.routeMile,
      kind: "updated",
      summary: formatUpdatedSummary(beforePoi, afterPoi, oldStatus, newStatus, etaText),
      oldState: oldStatus.state,
      newState: newStatus.state,
      etaText,
    });
  }

  for (const beforePoi of before) {
    if (beforePoi.routeM < currentRouteM) continue;
    if (afterById.has(beforePoi.id)) continue;

    const etaMs = etaEngine.etaToPoi(nowMs, currentRouteM, beforePoi, pace, profile, plannedStops);
    const etaText = ResupplySummary.time(etaMs, nowMs, beforePoi.tz);
    const oldStatus = statusEvaluator.evaluate(beforePoi, etaMs);

    record(beforePoi, {
      poiId: beforePoi.id,
      name: beforePoi.name,
      routeMile: beforePoi.routeMile,
      kind: "closed",
      summary: "Marked closed by riders",
      oldState: oldStatus.state,
      newState: "CLOSED",
      etaText,
    });
  }

  return [...deduped.values()]
    .map((entry) => entry.alert)
    .sort((a, b) => a.routeMile - b.routeMile || a.poiId.localeCompare(b.poiId));
}

export function formatAlertNotification(alerts: readonly StopUpdateAlert[]): { title: string; body: string } | null {
  if (alerts.length === 0) return null;
  if (alerts.length === 1) {
    const [only] = alerts;
    return {
      title: only.name,
      body: only.summary,
    };
  }

  const lines = alerts.slice(0, MAX_NOTIFICATION_ITEMS).map((a) => `${a.name}: ${a.summary}`);
  if (alerts.length > MAX_NOTIFICATION_ITEMS) {
    lines.push(`+${alerts.length - MAX_NOTIFICATION_ITEMS} more`);
  }
  return {
    title: `${alerts.length} stops ahead updated`,
    body: lines.join("\n"),
  };
}
