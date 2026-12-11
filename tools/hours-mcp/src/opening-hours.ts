import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface GeoLocation {
  lat: number;
  lon: number;
  tz: string;
}

export interface HoursCheck {
  /** Why the value isn't accepted, or null if it's clean opening_hours syntax. */
  error: string | null;
  /** opening_hours.js's cleaned-up reading of a loose value, if that one is clean. */
  suggestion: string | null;
  /** For an accepted value: the tidy spelling to store. */
  normalized: string | null;
}

export interface OpeningHoursInstance {
  getWarnings(): string[];
  prettifyValue(): string;
  getOpenIntervals(from: Date, to: Date): Array<[Date, Date, boolean, string | undefined]>;
}

export type OpeningHoursCtor = new (
  value: string,
  nominatim?: object | null,
  optional?: object,
) => OpeningHoursInstance;

const DEFAULT_WHERE: GeoLocation = {
  lat: 39.7392,
  lon: -104.9903,
  tz: "America/Denver",
};

const CA_ZONES = new Set([
  "America/Vancouver", "America/Edmonton", "America/Calgary", "America/Regina", "America/Swift_Current",
  "America/Winnipeg", "America/Toronto", "America/Montreal", "America/Halifax", "America/St_Johns",
  "America/Whitehorse", "America/Dawson", "America/Dawson_Creek", "America/Fort_Nelson", "America/Creston",
  "America/Moncton", "America/Glace_Bay", "America/Goose_Bay", "America/Iqaluit", "America/Rankin_Inlet",
  "America/Resolute", "America/Cambridge_Bay", "America/Inuvik", "America/Yellowknife", "America/Atikokan",
  "America/Blanc-Sablon", "America/Nipigon", "America/Thunder_Bay", "America/Rainy_River", "America/Pangnirtung",
]);

const MX_ZONES = new Set([
  "America/Mexico_City", "America/Monterrey", "America/Merida", "America/Cancun", "America/Chihuahua",
  "America/Ciudad_Juarez", "America/Ojinaga", "America/Hermosillo", "America/Mazatlan", "America/Tijuana",
  "America/Matamoros", "America/Bahia_Banderas",
]);

const US_ZONES = new Set([
  "America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles",
  "America/Anchorage", "America/Juneau", "America/Sitka", "America/Metlakatla", "America/Yakutat", "America/Nome",
  "America/Adak", "America/Boise", "America/Detroit", "America/Menominee", "Pacific/Honolulu",
]);

export function countryForTz(tz: string): "us" | "ca" | "mx" | null {
  if (US_ZONES.has(tz) || /^America\/(Indiana|Kentucky|North_Dakota)\//.test(tz)) return "us";
  if (CA_ZONES.has(tz)) return "ca";
  if (MX_ZONES.has(tz)) return "mx";
  return null;
}

let cachedCtor: OpeningHoursCtor | null = null;

/**
 * Loads the `opening_hours` CommonJS module without requiring a local `npm install`.
 * Checks sibling workspace installs in `tools/prep/node_modules` and `server/node_modules`.
 */
export function loadOpeningHours(): OpeningHoursCtor {
  if (cachedCtor) return cachedCtor;
  const require = createRequire(import.meta.url);
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../prep/node_modules/opening_hours/build/opening_hours.js"),
    resolve(here, "../../../server/node_modules/opening_hours/build/opening_hours.js"),
    resolve(here, "../node_modules/opening_hours/build/opening_hours.js"),
  ];

  const tried: string[] = [];
  for (const path of candidates) {
    tried.push(path);
    if (!existsSync(path)) continue;
    const mod = require(path) as OpeningHoursCtor | { default?: OpeningHoursCtor };
    const ctor = typeof mod === "function" ? mod : mod?.default;
    if (typeof ctor === "function") {
      cachedCtor = ctor;
      return ctor;
    }
  }

  try {
    const mod = require("opening_hours") as OpeningHoursCtor | { default?: OpeningHoursCtor };
    const ctor = typeof mod === "function" ? mod : mod?.default;
    if (typeof ctor === "function") {
      cachedCtor = ctor;
      return ctor;
    }
  } catch {
    tried.push("opening_hours (package resolution)");
  }

  throw new Error(
    `Could not load 'opening_hours'. Ensure dependencies are installed in tools/prep or server (tried: ${tried.join(", ")}).`,
  );
}

function parseOpeningHours(
  OH: OpeningHoursCtor,
  hours: string,
  where: GeoLocation,
): OpeningHoursInstance {
  const country = countryForTz(where.tz);
  return new OH(
    hours,
    {
      lat: String(where.lat),
      lon: String(where.lon),
      address: country ? { country_code: country } : {},
    },
    { mode: 0 },
  );
}

function firstLine(err: unknown): string {
  return String((err as Error)?.message ?? err).split("\n")[0];
}

function sameMeaning(
  OH: OpeningHoursCtor,
  a: string,
  b: string,
  where: GeoLocation,
): boolean {
  if (a === b) return true;
  const startMs = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const from = new Date(startMs);
  const to = new Date(startMs + 28 * 86_400_000);
  try {
    const spansA = parseOpeningHours(OH, a, where)
      .getOpenIntervals(from, to)
      .map(([s, e, u, c]) => [s.getTime(), e.getTime(), u, c ?? null]);
    const spansB = parseOpeningHours(OH, b, where)
      .getOpenIntervals(from, to)
      .map(([s, e, u, c]) => [s.getTime(), e.getTime(), u, c ?? null]);
    return JSON.stringify(spansA) === JSON.stringify(spansB);
  } catch {
    return false;
  }
}

/**
 * Strict validation matching `server/src/hours.ts`:
 * any parse error or `getWarnings().length > 0` is rejected.
 */
export function checkHours(
  hours: string,
  where: GeoLocation = DEFAULT_WHERE,
): HoursCheck {
  const trimmed = hours.trim();
  if (!trimmed) {
    return { error: "Empty opening_hours string", suggestion: null, normalized: null };
  }
  const OH = loadOpeningHours();
  let oh: OpeningHoursInstance;
  try {
    oh = parseOpeningHours(OH, trimmed, where);
  } catch (err) {
    return { error: firstLine(err), suggestion: null, normalized: null };
  }

  const warnings = oh.getWarnings();
  if (warnings.length === 0) {
    let normalized = trimmed;
    try {
      const pretty = oh.prettifyValue();
      if (
        pretty &&
        parseOpeningHours(OH, pretty, where).getWarnings().length === 0 &&
        sameMeaning(OH, trimmed, pretty, where)
      ) {
        normalized = pretty;
      }
    } catch {
      normalized = trimmed;
    }
    return { error: null, suggestion: null, normalized };
  }

  let suggestion: string | null = null;
  try {
    const pretty = oh.prettifyValue();
    if (
      pretty &&
      pretty !== trimmed &&
      parseOpeningHours(OH, pretty, where).getWarnings().length === 0
    ) {
      suggestion = pretty;
    }
  } catch {
    suggestion = null;
  }
  const why = firstLine(warnings[0])
    .replace(/^.*<---\s*/, "")
    .replace(/^\((.*)\)$/, "$1");
  return {
    error: `Not standard opening_hours syntax: ${why}`,
    suggestion,
    normalized: null,
  };
}
