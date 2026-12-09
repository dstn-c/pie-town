// Hours validation, preview and expansion in the Worker. Shares the zone-free expansion
// with the prep tool (tools/prep/src/hours-expand.ts), so published spans match prep's.
import OpeningHours from "opening_hours";
import { countryForTz, expandOneZoned, raceWindow, type HoursWindow, type OpeningHoursCtor, type Span } from "../../tools/prep/src/hours-expand.ts";

const OH = OpeningHours as unknown as OpeningHoursCtor;

export { raceWindow, type HoursWindow, type Span };

export function isValidZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface HoursCheck {
  /** Why the value isn't accepted, or null if it's clean opening_hours syntax. */
  error: string | null;
  /** opening_hours.js's cleaned-up reading of a loose value ("7am-9pm daily" → "Mo-Su 07:00-21:00"), if that one is clean. */
  suggestion: string | null;
}

function parse(hours: string, where: { lat: number; lon: number; tz: string }): any {
  const country = countryForTz(where.tz);
  return new (OpeningHours as any)(hours, { lat: String(where.lat), lon: String(where.lon), address: country ? { country_code: country } : {} }, { mode: 0 });
}

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0];

/**
 * Strict check: opening_hours.js accepts many loose forms with warnings (and sometimes reads
 * them wrongly: "7 till 7" → "7-7"), so any warning is an error here. The prettified value is
 * offered as a suggestion when it parses cleanly.
 */
export function checkHours(hours: string, where: { lat: number; lon: number; tz: string }): HoursCheck {
  let oh: any;
  try {
    oh = parse(hours, where);
  } catch (e) {
    return { error: firstLine(e), suggestion: null };
  }
  const warnings: string[] = oh.getWarnings();
  if (warnings.length === 0) return { error: null, suggestion: null };
  let suggestion: string | null = null;
  try {
    const pretty: string = oh.prettifyValue();
    if (pretty && pretty !== hours && parse(pretty, where).getWarnings().length === 0) suggestion = pretty;
  } catch {
    suggestion = null;
  }
  const why = firstLine(warnings[0]).replace(/^.*<---\s*/, "").replace(/^\((.*)\)$/, "$1");
  return { error: `Not standard opening_hours syntax: ${why}`, suggestion };
}

export function expand(hours: string, where: { lat: number; lon: number; tz: string }, window: HoursWindow): { open: Span[]; openUnknown: Span[] } {
  return expandOneZoned(OH, hours, { ...where, country: countryForTz(where.tz) }, window);
}
