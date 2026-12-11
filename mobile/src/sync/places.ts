import * as Location from "expo-location";
import { Platform } from "react-native";
import {
  applyPlaceLookup,
  clusterUnresolvedPois,
  formatGeocodePlace,
  formatNominatimAddress,
  placeGridKey,
  propagateNearbyTowns,
} from "../core/places.ts";
import type { RoutePoi } from "../core/types.ts";
import { loadPlaceCache, savePlaceCache } from "./cache.ts";

const NATIVE_DELAY_MS = 220;
const NOMINATIM_DELAY_MS = 1150;
const MAX_CONSECUTIVE_FAILURES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function canUseNativeGeocoder(): Promise<boolean> {
  if (Platform.OS === "ios") return true;
  if (Platform.OS === "android") {
    try {
      const perm = await Location.getForegroundPermissionsAsync();
      return perm.status === "granted";
    } catch {
      return false;
    }
  }
  return false;
}

async function reverseGeocodeNative(lat: number, lon: number): Promise<string | null> {
  const results = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lon });
  const first = results[0];
  if (!first) return null;
  return formatGeocodePlace({
    city: first.city,
    district: first.district,
    subregion: first.subregion,
    region: first.region,
    country: first.country,
    isoCountryCode: first.isoCountryCode,
  });
}

async function reverseGeocodeNominatim(lat: number, lon: number): Promise<string | null> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
    lat.toFixed(5),
  )}&lon=${encodeURIComponent(lon.toFixed(5))}&zoom=12&addressdetails=1`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "Accept-Language": "en",
      "User-Agent": "PieTownMobile/1.0 (+https://pie-town-routes.pages.dev)",
    },
  });
  if (!res.ok) {
    throw new Error(`Nominatim HTTP ${res.status}`);
  }
  const json = (await res.json()) as { address?: Record<string, unknown> };
  return formatNominatimAddress(json.address);
}

/**
 * Synchronous-style offline pass using already-cached places and nearby OSM `addr:city` tags.
 * Safe to run during route import/refresh with zero network overhead.
 */
export async function applyCachedPlacesOffline(pois: readonly RoutePoi[]): Promise<{
  pois: RoutePoi[];
  changed: boolean;
}> {
  const cache = await loadPlaceCache();
  const propagated = propagateNearbyTowns(pois);
  const applied = applyPlaceLookup(propagated.pois, cache);
  return {
    pois: applied.pois,
    changed: propagated.changed || applied.changed,
  };
}

export interface ResolveRoutePlacesOptions {
  /** Prioritize clusters at or ahead of this route distance (meters) first. */
  prioritizeFromRouteM?: number;
  /** Cap network geocoder lookups per pass to stay polite on very long routes. */
  maxLookups?: number;
  /** Checked before each lookup to abort cleanly when the user switches routes. */
  isCancelled?: () => boolean;
  /** Called progressively as batches of towns resolve. */
  onUpdate?: (pois: RoutePoi[]) => void;
}

/**
 * Resolves human-readable town/area names ("Eureka, KS", "Council Grove, KS", "Chase County, KS")
 * for route POIs. Uses local cache and nearby OSM tags first, then clusters remaining POIs (~2.5 km)
 * so an entire town resolves in a single geocoder lookup and is persisted offline forever after.
 */
export async function resolveRoutePlaces(
  initialPois: readonly RoutePoi[],
  options: ResolveRoutePlacesOptions = {},
): Promise<{ pois: RoutePoi[]; changed: boolean }> {
  const { prioritizeFromRouteM = 0, maxLookups = 80, isCancelled, onUpdate } = options;

  const cache = await loadPlaceCache();
  const propagated = propagateNearbyTowns(initialPois);
  const cachedPass = applyPlaceLookup(propagated.pois, cache);
  let workingPois = cachedPass.pois;
  let anyChanged = propagated.changed || cachedPass.changed;

  if (anyChanged && !isCancelled?.()) {
    onUpdate?.(workingPois);
  }

  const clusters = clusterUnresolvedPois(workingPois, cache);
  if (clusters.length === 0 || isCancelled?.()) {
    return { pois: workingPois, changed: anyChanged };
  }

  // Sort clusters so towns right ahead of the rider resolve first.
  const ordered = [...clusters].sort((a, b) => {
    const aMinM = Math.min(...a.indices.map((i) => workingPois[i].routeM));
    const bMinM = Math.min(...b.indices.map((i) => workingPois[i].routeM));
    const aAhead = aMinM >= prioritizeFromRouteM ? 0 : 1;
    const bAhead = bMinM >= prioritizeFromRouteM ? 0 : 1;
    if (aAhead !== bAhead) return aAhead - bAhead;
    return aMinM - bMinM;
  });

  let useNative = await canUseNativeGeocoder();
  let cacheDirty = false;
  let resolvedInBatch = 0;
  let failures = 0;
  let lookups = 0;

  for (const cluster of ordered) {
    if (isCancelled?.() || lookups >= maxLookups || failures >= MAX_CONSECUTIVE_FAILURES) break;
    lookups++;

    let label: string | null = null;
    try {
      if (useNative) {
        try {
          label = await reverseGeocodeNative(cluster.lat, cluster.lon);
        } catch {
          // If native geocoder fails (e.g. Android permissions or unavailable service), fall back once to Nominatim.
          useNative = false;
          label = await reverseGeocodeNominatim(cluster.lat, cluster.lon);
        }
      } else {
        label = await reverseGeocodeNominatim(cluster.lat, cluster.lon);
      }
      failures = 0;
    } catch {
      failures++;
      continue;
    }

    if (label) {
      cache[cluster.key] = label;
      for (const idx of cluster.indices) {
        const poi = workingPois[idx];
        cache[placeGridKey(poi.lat, poi.lon)] = label;
      }
      cacheDirty = true;
      resolvedInBatch++;

      const next = applyPlaceLookup(workingPois, cache);
      if (next.changed) {
        workingPois = next.pois;
        anyChanged = true;
      }

      if (resolvedInBatch >= 3 && !isCancelled?.()) {
        resolvedInBatch = 0;
        onUpdate?.(workingPois);
        await savePlaceCache(cache);
        cacheDirty = false;
      }
    }

    if (lookups < ordered.length && lookups < maxLookups && !isCancelled?.()) {
      await sleep(useNative ? NATIVE_DELAY_MS : NOMINATIM_DELAY_MS);
    }
  }

  if (cacheDirty) {
    await savePlaceCache(cache);
  }
  if (anyChanged && !isCancelled?.()) {
    onUpdate?.(workingPois);
  }

  return { pois: workingPois, changed: anyChanged };
}
