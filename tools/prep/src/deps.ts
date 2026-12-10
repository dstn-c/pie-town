// Loaders for the two third-party libraries, kept behind dynamic imports so
// the rest of the pipeline (and its tests) runs without them installed.

export async function loadTzLookup(): Promise<(lat: number, lon: number) => string> {
  const mod: any = await import("@photostructure/tz-lookup");
  const fn = (mod.default ?? mod) as (lat: number, lon: number) => string;
  return (lat, lon) => fn(lat, lon);
}

export async function loadHoursChecker(): Promise<(hours: string) => string | null> {
  const mod: any = await import("opening_hours");
  const OpeningHours = mod.default ?? mod;
  return (hours) => {
    try {
      new OpeningHours(hours);
      return null;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      // Values using public/school holidays (PH/SH) need a country/state to
      // evaluate. The syntax is fine; the Karoo side decides how to treat them.
      if (/holiday|country code|nominatim/i.test(msg)) return null;
      return msg.split("\n")[0];
    }
  };
}

/** The opening_hours.js class, for expanding hours into spans (src/hours-expand.ts). */
export async function loadOpeningHours(): Promise<import("./hours-expand.ts").OpeningHoursCtor> {
  const mod: any = await import("opening_hours");
  return mod.default ?? mod;
}
