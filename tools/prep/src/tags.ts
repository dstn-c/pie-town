// The OSM tags the classifier can use, in one place. Both data sources are
// built from this: Overpass query filters (overpass.ts) and osmium
// tags-filter expressions (osm-extract.ts). Keep in sync with classify.ts.

export const POI_TAGS: Readonly<Record<string, readonly string[]>> = {
  amenity: ["restaurant", "cafe", "fast_food", "fuel", "drinking_water", "water_point"],
  shop: ["convenience", "supermarket", "general", "bicycle"],
  natural: ["spring"],
  tourism: ["hotel", "motel", "guest_house", "hostel", "camp_site"],
};

/** Overpass filters, e.g. `[amenity~"^(restaurant|cafe)$"]` or `[natural=spring]`. */
export function overpassFilters(): string[] {
  return Object.entries(POI_TAGS).map(([k, vs]) => (vs.length === 1 ? `[${k}=${vs[0]}]` : `[${k}~"^(${vs.join("|")})$"]`));
}

/** osmium tags-filter expressions, e.g. `nwr/amenity=restaurant,cafe`. */
export function osmiumFilters(): string[] {
  return Object.entries(POI_TAGS).map(([k, vs]) => `nwr/${k}=${vs.join(",")}`);
}

/** True if the tags would match any filter (used to drop stray features). */
export function hasPoiTag(tags: Record<string, string>): boolean {
  return Object.entries(POI_TAGS).some(([k, vs]) => tags[k] !== undefined && vs.includes(tags[k]));
}
