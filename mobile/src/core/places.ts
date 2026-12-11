import { haversineM } from "../prep/index.ts";
import type { RoutePoi } from "./types.ts";

/** ~2.2 km grid cell size so all POIs in the same small town share one cached lookup. */
const GRID_LAT_DEG = 0.02;
const GRID_LON_DEG = 0.025;

export const DEFAULT_CLUSTER_RADIUS_M = 2500;

export interface PlaceCluster {
  key: string;
  lat: number;
  lon: number;
  indices: number[];
}

export interface ReverseGeocodeInput {
  city?: string | null;
  district?: string | null;
  subregion?: string | null;
  region?: string | null;
  country?: string | null;
  isoCountryCode?: string | null;
}

const REGION_ABBR: Record<string, string> = {
  // US states & DC
  alabama: "AL",
  alaska: "AK",
  arizona: "AZ",
  arkansas: "AR",
  california: "CA",
  colorado: "CO",
  connecticut: "CT",
  delaware: "DE",
  "district of columbia": "DC",
  florida: "FL",
  georgia: "GA",
  hawaii: "HI",
  idaho: "ID",
  illinois: "IL",
  indiana: "IN",
  iowa: "IA",
  kansas: "KS",
  kentucky: "KY",
  louisiana: "LA",
  maine: "ME",
  maryland: "MD",
  massachusetts: "MA",
  michigan: "MI",
  minnesota: "MN",
  mississippi: "MS",
  missouri: "MO",
  montana: "MT",
  nebraska: "NE",
  nevada: "NV",
  "new hampshire": "NH",
  "new jersey": "NJ",
  "new mexico": "NM",
  "new york": "NY",
  "north carolina": "NC",
  "north dakota": "ND",
  ohio: "OH",
  oklahoma: "OK",
  oregon: "OR",
  pennsylvania: "PA",
  "rhode island": "RI",
  "south carolina": "SC",
  "south dakota": "SD",
  tennessee: "TN",
  texas: "TX",
  utah: "UT",
  vermont: "VT",
  virginia: "VA",
  washington: "WA",
  "west virginia": "WV",
  wisconsin: "WI",
  wyoming: "WY",
  // Canadian provinces & territories
  alberta: "AB",
  "british columbia": "BC",
  manitoba: "MB",
  "new brunswick": "NB",
  "newfoundland and labrador": "NL",
  "northwest territories": "NT",
  "nova scotia": "NS",
  nunavut: "NU",
  ontario: "ON",
  "prince edward island": "PE",
  quebec: "QC",
  "québec": "QC",
  saskatchewan: "SK",
  yukon: "YT",
};

function cleanPart(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function abbreviateRegion(region?: string | null): string | null {
  const cleaned = cleanPart(region);
  if (!cleaned) return null;
  if (/^[A-Z]{2}$/.test(cleaned)) return cleaned;
  const mapped = REGION_ABBR[cleaned.toLowerCase()];
  return mapped ?? cleaned;
}

/** Formats a reverse-geocoded address into a compact town/area label like "Council Grove, KS" or "Chase County, KS". */
export function formatGeocodePlace(geo: ReverseGeocodeInput): string | null {
  const city = cleanPart(geo.city);
  const district = cleanPart(geo.district);
  const subregion = cleanPart(geo.subregion);
  const region = abbreviateRegion(geo.region);

  const primary = city ?? district ?? subregion;
  if (primary && region && primary.toLowerCase() !== region.toLowerCase()) {
    return `${primary}, ${region}`;
  }
  if (primary) return primary;
  if (region) return region;
  return cleanPart(geo.country);
}

/** Parses an OSM Nominatim reverse-geocode `address` object into a compact town/area label. */
export function formatNominatimAddress(address: Record<string, unknown> | null | undefined): string | null {
  if (!address || typeof address !== "object") return null;
  const str = (key: string): string | null => (typeof address[key] === "string" ? cleanPart(address[key]) : null);
  const locality =
    str("city") ??
    str("town") ??
    str("village") ??
    str("hamlet") ??
    str("municipality") ??
    str("suburb") ??
    str("isolated_dwelling") ??
    str("locality");
  const county = str("county") ?? str("state_district");
  const stateCode = str("ISO3166-2-lvl4")?.replace(/^[A-Z]{2}-/, "") ?? null;
  const state = stateCode ?? str("state") ?? str("province") ?? str("territory");
  return formatGeocodePlace({
    city: locality,
    subregion: county,
    region: state,
    country: str("country"),
  });
}

/** Quantizes a lat/lon into a ~2.2 km grid key for persistent local place caching. */
export function placeGridKey(lat: number, lon: number): string {
  const i = Math.round(lat / GRID_LAT_DEG);
  const j = Math.round(lon / GRID_LON_DEG);
  return `${i}_${j}`;
}

/** True when a POI already has a full "Town, ST"-style label (vs. empty or bare OSM town name). */
export function hasStateQualifiedTown(town?: string | null): boolean {
  return typeof town === "string" && town.includes(",");
}

/**
 * Propagates known `poi.town` tags (e.g., OSM `addr:city`) to neighboring POIs in the same town
 * that lack a town tag, completely offline.
 */
export function propagateNearbyTowns(
  pois: readonly RoutePoi[],
  radiusM = DEFAULT_CLUSTER_RADIUS_M,
): { pois: RoutePoi[]; changed: boolean } {
  const known = pois.filter((p) => cleanPart(p.town) !== null);
  if (known.length === 0) return { pois: [...pois], changed: false };

  let changed = false;
  const next = pois.map((poi) => {
    if (cleanPart(poi.town) !== null) return poi;
    let bestTown: string | null = null;
    let bestDist = radiusM;
    for (const ref of known) {
      const d = haversineM({ lat: poi.lat, lon: poi.lon }, { lat: ref.lat, lon: ref.lon });
      if (d <= bestDist) {
        bestDist = d;
        bestTown = ref.town ?? null;
      }
    }
    if (!bestTown) return poi;
    changed = true;
    return { ...poi, town: bestTown };
  });

  return { pois: next, changed };
}

/**
 * Applies cached `gridKey -> placeLabel` entries onto POIs.
 * Fills missing `town` values and upgrades bare OSM town names ("Council Grove") when the cached
 * place adds a state/region suffix ("Council Grove, KS").
 */
export function applyPlaceLookup(
  pois: readonly RoutePoi[],
  cache: Readonly<Record<string, string>>,
): { pois: RoutePoi[]; changed: boolean } {
  let changed = false;
  const next = pois.map((poi) => {
    const label = cleanPart(cache[placeGridKey(poi.lat, poi.lon)]);
    if (!label) return poi;
    const existing = cleanPart(poi.town);
    if (!existing) {
      changed = true;
      return { ...poi, town: label };
    }
    // Upgrade bare "Council Grove" → "Council Grove, KS" when the geocode matches the same place.
    if (!hasStateQualifiedTown(existing) && label.toLowerCase().startsWith(`${existing.toLowerCase()},`)) {
      changed = true;
      return { ...poi, town: label };
    }
    return poi;
  });
  return { pois: next, changed };
}

/**
 * Groups POIs that still need a town/area lookup (missing `town`, or bare town without state)
 * into proximity clusters so a whole town is reverse-geocoded in a single request.
 */
export function clusterUnresolvedPois(
  pois: readonly RoutePoi[],
  cache: Readonly<Record<string, string>>,
  radiusM = DEFAULT_CLUSTER_RADIUS_M,
): PlaceCluster[] {
  const clusters: PlaceCluster[] = [];

  pois.forEach((poi, index) => {
    const existing = cleanPart(poi.town);
    if (existing && hasStateQualifiedTown(existing)) return;
    const gridKey = placeGridKey(poi.lat, poi.lon);
    if (cleanPart(cache[gridKey])) return;

    const match = clusters.find(
      (c) => haversineM({ lat: poi.lat, lon: poi.lon }, { lat: c.lat, lon: c.lon }) <= radiusM,
    );
    if (match) {
      match.indices.push(index);
    } else {
      clusters.push({
        key: gridKey,
        lat: poi.lat,
        lon: poi.lon,
        indices: [index],
      });
    }
  });

  return clusters;
}
