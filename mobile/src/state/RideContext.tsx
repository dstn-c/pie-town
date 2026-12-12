import * as Location from "expo-location";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, useColorScheme } from "react-native";
import { selectApproachAlerts } from "../core/approach.ts";
import { ElevationProfile, EtaEngine } from "../core/eta.ts";
import { CompositeHoursEvaluator, IntervalHoursEvaluator, OsmHoursEvaluator } from "../core/hours.ts";
import { ResupplyPlanner, ResupplySummary } from "../core/planner.ts";
import { RoutePositionTracker } from "../core/position.ts";
import { StatusEvaluator } from "../core/status.ts";
import {
  METERS_PER_MILE,
  type AheadLine,
  type CategorySummary,
  type PaceEstimate,
  type PositionSample,
  type RoutePoi,
} from "../core/types.ts";
import { buildRoute, type Route } from "../prep/index.ts";
import { evaluateAndNotifyStopUpdates, syncBackgroundRegistration } from "../sync/background.ts";
import {
  DEFAULT_SETTINGS,
  deleteSavedRoute,
  listSavedRoutes,
  loadActiveRouteId,
  loadPaceSamples,
  loadRoutePosition,
  loadSavedRoute,
  loadSettings,
  saveActiveRouteId,
  savePaceSamples,
  saveRoute,
  saveRoutePosition,
  saveSettings,
  type AppSettings,
  type SavedRouteMeta,
  type StoredRoutePayload,
} from "../sync/cache.ts";
import type { CatalogEntry } from "../sync/api.ts";
import {
  importCatalogRoute,
  importGpxRoute,
  refreshRouteFixes,
  rematchRouteCorridor,
  type LoadProgress,
} from "../sync/loader.ts";
import { sendApproachNotification } from "../sync/notifications.ts";
import { resolveRoutePlaces } from "../sync/places.ts";
import { PALETTE, type ThemeColors, type ThemeMode } from "../theme/tokens.ts";

interface RideContextValue {
  ready: boolean;
  theme: ThemeMode;
  colors: ThemeColors;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  savedRoutes: SavedRouteMeta[];
  activeRoute: StoredRoutePayload | null;
  selectRoute: (id: string) => Promise<void>;
  removeRoute: (id: string) => Promise<void>;
  importGpx: (gpxText: string, fileName: string, onProgress?: (p: LoadProgress) => void) => Promise<void>;
  importFromCatalog: (entry: CatalogEntry) => Promise<void>;
  syncActiveFixes: () => Promise<void>;
  rematchActiveCorridor: (corridorM: number) => Promise<number | null>;
  /** Current position along route in meters. */
  currentRouteM: number;
  setManualMile: (mile: number) => void;
  snapGpsOnce: () => Promise<void>;
  /** Optional simulated start time (UTC ms) in Planner Mode, or null for live clock. */
  plannerNowMs: number | null;
  setPlannerNowMs: (ms: number | null) => void;
  /** Optional simulated flat speed (m/s) in Planner Mode, or null to use live/default pace. */
  plannerSpeedMps: number | null;
  setPlannerSpeedMps: (mps: number | null) => void;
  pace: PaceEstimate;
  gpsStatus: { active: boolean; onRoute: boolean | null; offRouteM: number | null; error: string | null };
  foodSummary: CategorySummary | null;
  waterSummary: CategorySummary | null;
  aheadLines: AheadLine[];
  routeLengthMi: number;
}

const RideContext = createContext<RideContextValue | null>(null);

export function RideProvider({ children }: { children: React.ReactNode }) {
  const systemScheme = useColorScheme();
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [savedRoutes, setSavedRoutes] = useState<SavedRouteMeta[]>([]);
  const [activeRoute, setActiveRoute] = useState<StoredRoutePayload | null>(null);
  const [samples, setSamples] = useState<PositionSample[]>([]);
  const [currentRouteM, setCurrentRouteM] = useState(0);
  const [plannerNowMs, setPlannerNowMs] = useState<number | null>(null);
  const [plannerSpeedMps, setPlannerSpeedMps] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [appActive, setAppActive] = useState(() => AppState.currentState === "active");
  const [gpsStatus, setGpsStatus] = useState<{
    active: boolean;
    onRoute: boolean | null;
    offRouteM: number | null;
    error: string | null;
  }>({ active: false, onRoute: null, offRouteM: null, error: null });

  const trackerRef = useRef<RoutePositionTracker | null>(null);
  const currentRouteMRef = useRef(0);
  const samplesRef = useRef<PositionSample[]>([]);
  const lastDiskFlushMsRef = useRef(0);
  const activeRouteIdRef = useRef<string | null>(null);
  const activeRouteRef = useRef<StoredRoutePayload | null>(null);
  const notifiedApproachRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    activeRouteIdRef.current = activeRoute?.meta.id ?? null;
    activeRouteRef.current = activeRoute;
  }, [activeRoute]);

  useEffect(() => {
    samplesRef.current = samples;
  }, [samples]);

  const flushPositionToDisk = useCallback(() => {
    const id = activeRouteIdRef.current;
    if (!id) return;
    lastDiskFlushMsRef.current = Date.now();
    void saveRoutePosition(id, currentRouteMRef.current);
    void savePaceSamples(id, samplesRef.current);
  }, []);

  const applyRoutePositionM = useCallback((alongM: number) => {
    const clamped = Math.max(0, alongM);
    currentRouteMRef.current = clamped;
    setCurrentRouteM(clamped);
  }, []);

  // Track foreground/background state so GPS, timers, and disk flushes stop when pocketed.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      const active = next === "active";
      setAppActive(active);
      if (active) {
        setNowMs(Date.now());
      } else {
        flushPositionToDisk();
      }
    });
    return () => sub.remove();
  }, [flushPositionToDisk]);

  // Refresh clock every 30s only while app is in the foreground.
  useEffect(() => {
    if (!appActive) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [appActive]);

  // Load persisted settings, routes, and active route on boot.
  useEffect(() => {
    let alive = true;
    (async () => {
      const [s, routes, activeId] = await Promise.all([
        loadSettings(),
        listSavedRoutes(),
        loadActiveRouteId(),
      ]);
      if (!alive) return;
      setSettings(s);
      setSavedRoutes(routes);
      const targetId = activeId ?? routes[0]?.id ?? null;
      if (targetId) {
        const loaded = await loadSavedRoute(targetId);
        if (alive && loaded) {
          setActiveRoute(loaded);
          const [loadedSamples, loadedPos] = await Promise.all([
            loadPaceSamples(loaded.meta.id),
            loadRoutePosition(loaded.meta.id),
          ]);
          if (alive) {
            setSamples(loadedSamples);
            applyRoutePositionM(loadedPos);
          }
        }
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [applyRoutePositionM]);

  // Keep background fix-sync task registration aligned with settings.alertsEnabled.
  useEffect(() => {
    if (!ready) return;
    void syncBackgroundRegistration(settings.alertsEnabled);
  }, [ready, settings.alertsEnabled]);

  // Background-resolve town/area labels for stops on the active route and persist them offline.
  const activeRouteId = activeRoute?.meta.id ?? null;
  const activeRouteUpdatedAt = activeRoute?.meta.updatedAt ?? null;
  useEffect(() => {
    if (!ready || !appActive || !activeRouteId) return;
    const snapshot = activeRouteRef.current;
    if (!snapshot || snapshot.meta.id !== activeRouteId || snapshot.pois.length === 0) return;

    let cancelled = false;
    void (async () => {
      const result = await resolveRoutePlaces(snapshot.pois, {
        prioritizeFromRouteM: currentRouteMRef.current,
        isCancelled: () => cancelled,
        onUpdate: (updatedPois) => {
          if (cancelled) return;
          setActiveRoute((prev) =>
            prev && prev.meta.id === activeRouteId ? { ...prev, pois: updatedPois } : prev,
          );
        },
      });
      if (!cancelled && result.changed) {
        const latest = activeRouteRef.current;
        if (latest && latest.meta.id === activeRouteId) {
          await saveRoute({ ...latest, pois: result.pois });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ready, appActive, activeRouteId, activeRouteUpdatedAt]);

  const routeModel: { route: Route | null; profile: ElevationProfile | null } = useMemo(() => {
    if (!activeRoute || activeRoute.track.length < 2) return { route: null, profile: null };
    const route = buildRoute(activeRoute.track.map(([lat, lon, ele]) => ({ lat, lon, ele })));
    return { route, profile: ElevationProfile.fromRoute(route) };
  }, [activeRoute]);

  useEffect(() => {
    if (routeModel.route) {
      const tracker = new RoutePositionTracker(routeModel.route);
      tracker.setManualAlongM(currentRouteMRef.current);
      trackerRef.current = tracker;
    } else {
      trackerRef.current = null;
    }
  }, [routeModel.route]);

  // Live GPS tracking only while foregrounded (`appActive`) and enabled.
  useEffect(() => {
    if (!appActive || settings.gpsMode === "manual" || !routeModel.route || !activeRoute) {
      setGpsStatus({ active: false, onRoute: null, offRouteM: null, error: null });
      return;
    }

    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;

    (async () => {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (cancelled) return;
      if (perm.status !== "granted") {
        setGpsStatus({ active: false, onRoute: null, offRouteM: null, error: "Location permission denied" });
        return;
      }

      const timeInterval = settings.gpsMode === "saver" ? 60_000 : 15_000;
      const distanceInterval = settings.gpsMode === "saver" ? 150 : 50;
      setGpsStatus({ active: true, onRoute: null, offRouteM: null, error: null });

      sub = await Location.watchPositionAsync(
        {
          accuracy: settings.gpsMode === "saver" ? Location.Accuracy.Balanced : Location.Accuracy.High,
          timeInterval,
          distanceInterval,
        },
        (loc) => {
          const tracker = trackerRef.current;
          if (!tracker) return;
          const upd = tracker.update({ lat: loc.coords.latitude, lon: loc.coords.longitude });
          if (!upd) return;
          applyRoutePositionM(upd.alongM);
          setGpsStatus({ active: true, onRoute: upd.onRoute, offRouteM: Math.round(upd.offRouteM), error: null });

          const speed = loc.coords.speed ?? 0;
          const isMoving = upd.onRoute && speed > 0.7;
          const sample: PositionSample = {
            timestampMs: loc.timestamp || Date.now(),
            distanceAlongRouteM: upd.alongM,
            elevationM: loc.coords.altitude ?? 0,
            isMoving,
          };
          const nextSamples = [...samplesRef.current.slice(-399), sample];
          samplesRef.current = nextSamples;
          setSamples(nextSamples);

          // Throttle flash writes to once every 2 minutes during continuous riding; backgrounding flushes immediately.
          if (Date.now() - lastDiskFlushMsRef.current >= 120_000) {
            flushPositionToDisk();
          }
        },
      );
    })();

    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [appActive, settings.gpsMode, routeModel.route, activeRoute, applyRoutePositionM, flushPositionToDisk]);

  const updateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void saveSettings(next);
      return next;
    });
  }, []);

  const selectRoute = useCallback(
    async (id: string) => {
      const loaded = await loadSavedRoute(id);
      if (!loaded) return;
      setActiveRoute(loaded);
      await saveActiveRouteId(id);
      const [loadedSamples, loadedPos] = await Promise.all([
        loadPaceSamples(id),
        loadRoutePosition(id),
      ]);
      setSamples(loadedSamples);
      applyRoutePositionM(loadedPos);
    },
    [applyRoutePositionM],
  );

  const removeRoute = useCallback(
    async (id: string) => {
      await deleteSavedRoute(id);
      const nextList = await listSavedRoutes();
      setSavedRoutes(nextList);
      if (activeRoute?.meta.id === id) {
        const fallback = nextList[0] ? await loadSavedRoute(nextList[0].id) : null;
        setActiveRoute(fallback);
        await saveActiveRouteId(fallback?.meta.id ?? null);
        if (fallback) {
          const [loadedSamples, loadedPos] = await Promise.all([
            loadPaceSamples(fallback.meta.id),
            loadRoutePosition(fallback.meta.id),
          ]);
          setSamples(loadedSamples);
          applyRoutePositionM(loadedPos);
        } else {
          setSamples([]);
          applyRoutePositionM(0);
        }
      }
    },
    [activeRoute, applyRoutePositionM],
  );

  const importGpx = useCallback(
    async (gpxText: string, fileName: string, onProgress?: (p: LoadProgress) => void) => {
      const payload = await importGpxRoute(gpxText, fileName, settings.corridorM, onProgress);
      setSavedRoutes(await listSavedRoutes());
      setActiveRoute(payload);
      await saveActiveRouteId(payload.meta.id);
      setSamples([]);
      applyRoutePositionM(0);
    },
    [settings.corridorM, applyRoutePositionM],
  );

  const importFromCatalog = useCallback(
    async (entry: CatalogEntry) => {
      const payload = await importCatalogRoute(entry);
      setSavedRoutes(await listSavedRoutes());
      setActiveRoute(payload);
      await saveActiveRouteId(payload.meta.id);
      setSamples([]);
      applyRoutePositionM(0);
    },
    [applyRoutePositionM],
  );

  const setManualMile = useCallback(
    (mile: number) => {
      const meters = Math.max(0, mile) * METERS_PER_MILE;
      trackerRef.current?.setManualAlongM(meters);
      applyRoutePositionM(meters);
      if (activeRoute) {
        void saveRoutePosition(activeRoute.meta.id, meters);
      }
    },
    [activeRoute, applyRoutePositionM],
  );

  /** Single low-power GPS snap for riders using manual mode who want to sync their mile at a break. */
  const snapGpsOnce = useCallback(async () => {
    const tracker = trackerRef.current;
    if (!tracker || !activeRoute) return;
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== "granted") {
      setGpsStatus({ active: false, onRoute: null, offRouteM: null, error: "Location permission denied" });
      return;
    }
    const loc =
      (await Location.getLastKnownPositionAsync({ maxAge: 60_000, requiredAccuracy: 200 })) ??
      (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
    const upd = tracker.update({ lat: loc.coords.latitude, lon: loc.coords.longitude });
    if (!upd) return;
    applyRoutePositionM(upd.alongM);
    void saveRoutePosition(activeRoute.meta.id, upd.alongM);
    setGpsStatus({
      active: settings.gpsMode !== "manual",
      onRoute: upd.onRoute,
      offRouteM: Math.round(upd.offRouteM),
      error: null,
    });
  }, [activeRoute, applyRoutePositionM, settings.gpsMode]);

  const etaEngine = useMemo(
    () => new EtaEngine({ defaultFlatSpeedMps: settings.defaultSpeedMps }),
    [settings.defaultSpeedMps],
  );

  const pace = useMemo(() => {
    if (plannerSpeedMps !== null && plannerSpeedMps > 0) {
      return {
        flatSpeedMps: plannerSpeedMps,
        source: "default" as const,
        movingTimeMs: 0,
        observedSpeedMps: null,
      };
    }
    return etaEngine.estimatePace(samples);
  }, [etaEngine, samples, plannerSpeedMps]);

  const syncActiveFixes = useCallback(async () => {
    if (!activeRoute) return;
    const updated = await refreshRouteFixes(activeRoute, settings.corridorM);
    setActiveRoute(updated);
    setSavedRoutes(await listSavedRoutes());
    if (settings.alertsEnabled) {
      await evaluateAndNotifyStopUpdates({
        beforePois: activeRoute.pois,
        afterPois: updated.pois,
        currentRouteM,
        nowMs: plannerNowMs ?? Date.now(),
        pace,
        etaEngine,
        profile: routeModel.profile,
        settings,
      });
    }
  }, [activeRoute, settings, currentRouteM, plannerNowMs, pace, etaEngine, routeModel.profile]);

  const rematchActiveCorridor = useCallback(
    async (corridorM: number): Promise<number | null> => {
      if (!activeRoute || activeRoute.meta.source !== "gpx" || activeRoute.track.length < 2) {
        return null;
      }
      const updated = await rematchRouteCorridor(activeRoute, corridorM);
      setActiveRoute(updated);
      setSavedRoutes(await listSavedRoutes());
      return updated.pois.length;
    },
    [activeRoute],
  );

  const planner = useMemo(() => {
    const hoursEval = new CompositeHoursEvaluator(new OsmHoursEvaluator(), new IntervalHoursEvaluator());
    return new ResupplyPlanner(etaEngine, new StatusEvaluator(hoursEval, settings.tightMarginMin * 60_000));
  }, [etaEngine, settings.tightMarginMin]);

  const effectiveNowMs = plannerNowMs ?? nowMs;

  const { foodSummary, waterSummary, aheadLines } = useMemo(() => {
    if (!activeRoute) return { foodSummary: null, waterSummary: null, aheadLines: [] };
    const pois: RoutePoi[] = activeRoute.pois;
    const statuses = planner.upcoming(
      pois,
      effectiveNowMs,
      currentRouteM,
      pace,
      routeModel.profile,
      settings.plannedStops,
    );
    const food = ResupplySummary.category(
      "FOOD",
      planner.outlook(statuses, "food"),
      currentRouteM,
      effectiveNowMs,
      settings.imperial,
    );
    const water = ResupplySummary.category(
      "WATER",
      planner.outlook(statuses, "water"),
      currentRouteM,
      effectiveNowMs,
      settings.imperial,
    );
    const ahead = ResupplySummary.ahead(statuses, currentRouteM, effectiveNowMs, settings.imperial, 60);
    return { foodSummary: food, waterSummary: water, aheadLines: ahead };
  }, [activeRoute, planner, effectiveNowMs, currentRouteM, pace, routeModel.profile, settings.plannedStops, settings.imperial]);

  // Reset notified approaching stops when switching routes or changing the approach threshold.
  useEffect(() => {
    notifiedApproachRef.current.clear();
  }, [activeRouteId, settings.approachAlertM]);

  // Fire compact offline alerts when approaching stops along the route (never during Planner Mode).
  useEffect(() => {
    if (settings.approachAlertM <= 0 || plannerNowMs !== null) return;
    if (!activeRouteId || (!gpsStatus.active && currentRouteM <= 0)) return;
    if (aheadLines.length === 0) return;

    const alerts = selectApproachAlerts(
      aheadLines,
      currentRouteM,
      settings.approachAlertM,
      notifiedApproachRef.current,
      settings.imperial,
    );
    for (const alert of alerts) {
      void sendApproachNotification(alert.poiId, alert.title, alert.body);
    }
  }, [
    activeRouteId,
    currentRouteM,
    settings.approachAlertM,
    aheadLines,
    settings.imperial,
    plannerNowMs,
    gpsStatus.active,
  ]);

  const theme: ThemeMode =
    settings.themePreference === "auto"
      ? systemScheme === "dark"
        ? "dark"
        : "light"
      : settings.themePreference;

  const colors = PALETTE[theme];
  const routeLengthMi = activeRoute?.meta.lengthMi ?? 0;

  return (
    <RideContext.Provider
      value={{
        ready,
        theme,
        colors,
        settings,
        updateSettings,
        savedRoutes,
        activeRoute,
        selectRoute,
        removeRoute,
        importGpx,
        importFromCatalog,
        syncActiveFixes,
        rematchActiveCorridor,
        currentRouteM,
        setManualMile,
        snapGpsOnce,
        plannerNowMs,
        setPlannerNowMs,
        plannerSpeedMps,
        setPlannerSpeedMps,
        pace,
        gpsStatus,
        foodSummary,
        waterSummary,
        aheadLines,
        routeLengthMi,
      }}
    >
      {children}
    </RideContext.Provider>
  );
}

export function useRide(): RideContextValue {
  const ctx = useContext(RideContext);
  if (!ctx) throw new Error("useRide must be used inside RideProvider");
  return ctx;
}
