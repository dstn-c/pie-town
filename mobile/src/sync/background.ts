import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { ElevationProfile, EtaEngine } from "../core/eta.ts";
import { diffAheadStopUpdates, formatAlertNotification } from "../core/fixDiff.ts";
import { CompositeHoursEvaluator, IntervalHoursEvaluator, OsmHoursEvaluator } from "../core/hours.ts";
import { StatusEvaluator } from "../core/status.ts";
import type { PaceEstimate, RoutePoi } from "../core/types.ts";
import { buildRoute } from "../prep/index.ts";
import {
  loadActiveRouteId,
  loadPaceSamples,
  loadRoutePosition,
  loadSavedRoute,
  loadSettings,
  type AppSettings,
} from "./cache.ts";
import { refreshRouteFixes } from "./loader.ts";
import { sendStopUpdateNotification } from "./notifications.ts";

export const PIETOWN_FIX_SYNC_TASK = "pietown-fix-sync";
const BACKGROUND_SYNC_INTERVAL_MIN = 30;

export async function evaluateAndNotifyStopUpdates(opts: {
  beforePois: readonly RoutePoi[];
  afterPois: readonly RoutePoi[];
  currentRouteM: number;
  nowMs: number;
  pace: PaceEstimate;
  etaEngine: EtaEngine;
  profile: ElevationProfile | null;
  settings: AppSettings;
}): Promise<void> {
  const hoursEval = new CompositeHoursEvaluator(new OsmHoursEvaluator(), new IntervalHoursEvaluator());
  const statusEvaluator = new StatusEvaluator(hoursEval, opts.settings.tightMarginMin * 60_000);
  const alerts = diffAheadStopUpdates({
    before: opts.beforePois,
    after: opts.afterPois,
    currentRouteM: opts.currentRouteM,
    nowMs: opts.nowMs,
    pace: opts.pace,
    etaEngine: opts.etaEngine,
    statusEvaluator,
    profile: opts.profile,
    plannedStops: opts.settings.plannedStops,
    imperial: opts.settings.imperial,
  });

  const notification = formatAlertNotification(alerts);
  if (notification) {
    await sendStopUpdateNotification(notification.title, notification.body);
  }
}

async function runFixSyncTask(): Promise<BackgroundTask.BackgroundTaskResult> {
  try {
    const settings = await loadSettings();
    if (!settings.alertsEnabled) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const activeRouteId = await loadActiveRouteId();
    if (!activeRouteId) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const activeRoute = await loadSavedRoute(activeRouteId);
    if (
      !activeRoute ||
      activeRoute.meta.source !== "gpx" ||
      activeRoute.meta.cells.length === 0 ||
      activeRoute.track.length < 2
    ) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    // Avoid redundant network/CPU wakeups if fixes were just synced within the last 25 min.
    if (activeRoute.meta.fixesSyncedAt) {
      const ageMs = Date.now() - Date.parse(activeRoute.meta.fixesSyncedAt);
      if (Number.isFinite(ageMs) && ageMs < 25 * 60_000) {
        return BackgroundTask.BackgroundTaskResult.Success;
      }
    }

    const [currentRouteM, samples] = await Promise.all([
      loadRoutePosition(activeRouteId),
      loadPaceSamples(activeRouteId),
    ]);

    const updated = await refreshRouteFixes(activeRoute, settings.corridorM);
    const etaEngine = new EtaEngine({ defaultFlatSpeedMps: settings.defaultSpeedMps });
    const pace = etaEngine.estimatePace(samples);
    const route = buildRoute(updated.track.map(([lat, lon, ele]) => ({ lat, lon, ele })));
    const profile = ElevationProfile.fromRoute(route);

    await evaluateAndNotifyStopUpdates({
      beforePois: activeRoute.pois,
      afterPois: updated.pois,
      currentRouteM,
      nowMs: Date.now(),
      pace,
      etaEngine,
      profile,
      settings,
    });

    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
}

if (Platform.OS !== "web" && typeof TaskManager.defineTask === "function") {
  try {
    TaskManager.defineTask(PIETOWN_FIX_SYNC_TASK, runFixSyncTask);
  } catch {
    // Ignore in environments where TaskManager cannot register background tasks.
  }
}

/** Register or unregister the periodic background fix-sync task safely across runtimes. */
export async function syncBackgroundRegistration(enabled: boolean): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    if (typeof TaskManager.isAvailableAsync === "function") {
      const available = await TaskManager.isAvailableAsync();
      if (!available) return;
    }

    if (enabled) {
      if (typeof TaskManager.isTaskDefined === "function" && !TaskManager.isTaskDefined(PIETOWN_FIX_SYNC_TASK)) {
        return;
      }
      if (typeof BackgroundTask.getStatusAsync === "function") {
        const status = await BackgroundTask.getStatusAsync();
        if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
          return;
        }
      }
      await BackgroundTask.registerTaskAsync(PIETOWN_FIX_SYNC_TASK, {
        minimumInterval: BACKGROUND_SYNC_INTERVAL_MIN,
      });
    } else {
      if (typeof TaskManager.isTaskRegisteredAsync === "function") {
        const registered = await TaskManager.isTaskRegisteredAsync(PIETOWN_FIX_SYNC_TASK);
        if (!registered) return;
      }
      await BackgroundTask.unregisterTaskAsync(PIETOWN_FIX_SYNC_TASK);
    }
  } catch {
    // Gracefully ignore Expo Go, simulator, or unsupported-runtime errors.
  }
}
