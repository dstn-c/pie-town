// OSM tags → resupply categories. One element can yield several categories
// (e.g. a campground that has drinking water is lodging and water).
// Keep the tag list in sync with FILTERS in overpass.ts.

import type { Category } from "./schema.ts";

export interface Classified {
  category: Category;
  defaultName: string;
  note: string | null;
}

const FOOD_AMENITY: Record<string, string> = {
  restaurant: "Restaurant",
  cafe: "Cafe",
  fast_food: "Fast food",
};
const FOOD_SHOP: Record<string, string> = {
  convenience: "Convenience store",
  supermarket: "Supermarket",
  general: "General store",
};
const LODGING: Record<string, string> = {
  hotel: "Hotel",
  motel: "Motel",
  guest_house: "Guest house",
  hostel: "Hostel",
  camp_site: "Campground",
};

export function classify(tags: Record<string, string>): Classified[] {
  const out: Classified[] = [];
  const add = (c: Classified) => {
    if (!out.some((o) => o.category === c.category)) out.push(c);
  };
  const { amenity, shop, tourism, natural } = tags;

  // Food
  if (amenity && FOOD_AMENITY[amenity]) add({ category: "food", defaultName: FOOD_AMENITY[amenity], note: null });
  if (shop && FOOD_SHOP[shop]) add({ category: "food", defaultName: FOOD_SHOP[shop], note: null });
  // A fuel station only counts as food if it has a shop.
  if (amenity === "fuel" && ((shop && FOOD_SHOP[shop]) || tags["fuel:shop"] === "yes" || tags.convenience === "yes")) {
    add({ category: "food", defaultName: "Gas station store", note: null });
  }

  // Water
  if (amenity === "drinking_water" || amenity === "water_point") {
    add({ category: "water", defaultName: "Drinking water", note: null });
  }
  if (natural === "spring" && tags.drinking_water !== "no") {
    add({ category: "water", defaultName: "Spring", note: "Spring: treat before drinking" });
  }
  if (tourism === "camp_site" && tags.drinking_water === "yes") {
    add({ category: "water", defaultName: "Campground", note: "Campground water" });
  }

  // Lodging
  if (tourism && LODGING[tourism]) add({ category: "lodging", defaultName: LODGING[tourism], note: null });

  // Bike shops
  if (shop === "bicycle") add({ category: "bike", defaultName: "Bike shop", note: null });

  return out;
}
