import OpeningHours from "opening_hours";
import { countryForTz, wallToUtcMs } from "../prep/index.ts";
import type { RoutePoi } from "./types.ts";

export interface HoursEvaluation {
  isOpen: boolean;
  /** Real UTC epoch ms of the next open/close change, or null if none within horizon. */
  nextChangeMs: number | null;
  comment: string | null;
}

export interface HoursEvaluator {
  evaluate(poi: RoutePoi, etaMs: number): HoursEvaluation | null;
}

interface WallParts {
  year: number;
  month: number; // 1..12
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string; // YYYY-MM-DD
  weekday: string; // Mon, Tue, ...
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(tz: string): Intl.DateTimeFormat {
  let fmt = partsFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsFormatters.set(tz, fmt);
  }
  return fmt;
}

export function zonedParts(tz: string, utcMs: number): WallParts {
  const map: Record<string, string> = {};
  for (const p of getFormatter(tz).formatToParts(new Date(utcMs))) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour);
  const minute = Number(map.minute);
  const second = Number(map.second);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${map.year}-${map.month}-${map.day}`,
    weekday: map.weekday ?? "",
  };
}

/**
 * Converts a UTC instant into a JS `Date` whose local getters (`getHours`, `getDay`, ...)
 * equal the wall-clock fields in `tz`. This makes `opening_hours.js` evaluate in `tz`
 * regardless of the phone's own system timezone.
 *
 * Returns `null` if the wall-clock time falls inside a non-existent spring-forward hour
 * of the *device's* own system timezone (impossible to represent via local `Date` getters).
 */
function toLocalWallDate(tz: string, utcMs: number): Date | null {
  const p = zonedParts(tz, utcMs);
  const d = new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
  if (d.getHours() !== p.hour || d.getDate() !== p.day) return null;
  return d;
}

function fromLocalWallDate(tz: string, d: Date): number {
  const wallAsUtcMs = Date.UTC(
    d.getFullYear(),
    d.getMonth(),
    d.getDate(),
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    0,
  );
  return wallToUtcMs(tz, wallAsUtcMs);
}

const SUN_RE = /\b(sunrise|sunset|dawn|dusk)\b/i;

/**
 * Evaluates OSM `opening_hours` strings on the phone using `opening_hours.js`,
 * independent of the device's system timezone.
 */
export class OsmHoursEvaluator implements HoursEvaluator {
  private readonly cache = new Map<string, OpeningHours | null>();

  private parse(poi: RoutePoi): OpeningHours | null {
    if (!poi.hours) return null;
    const country = countryForTz(poi.tz);
    const key = `${poi.hours}\0${poi.lat.toFixed(3)}\0${poi.lon.toFixed(3)}\0${country ?? ""}`;
    if (this.cache.has(key)) return this.cache.get(key) ?? null;
    try {
      const oh = new OpeningHours(
        poi.hours,
        {
          lat: String(poi.lat),
          lon: String(poi.lon),
          address: country ? { country_code: country } : {},
        },
        0,
      );
      this.cache.set(key, oh);
      return oh;
    } catch {
      this.cache.set(key, null);
      return null;
    }
  }

  evaluate(poi: RoutePoi, etaMs: number): HoursEvaluation | null {
    if (!poi.hours) return null;
    const oh = this.parse(poi);
    if (!oh) return null;

    // For sunrise/sunset rules, opening_hours.js uses the Date's epoch ms for SunCalc
    // AND local getters for weekday/date matching. Standard wall-clock rules only use local getters.
    const wallDate = toLocalWallDate(poi.tz, etaMs);
    if (!wallDate) {
      // Fallback: if device TZ has a spring-forward gap on this exact wall minute,
      // sun rules aren't supported cleanly anyway; return null -> Unknown.
      return null;
    }

    try {
      // Limit getNextChange search to 14 days to avoid unbounded scans on weird rules.
      const horizon = new Date(wallDate.getTime() + 14 * 86_400_000);
      const isUnknown = oh.getUnknown(wallDate);
      if (isUnknown) return null;
      const isOpen = oh.getState(wallDate);
      // Sun rules evaluate SunCalc at the Date's epoch timestamp; when device TZ != poi.tz,
      // sunrise/sunset shifts by (deviceOffset - poiOffset) unless adjusted, so treat sun rules
      // cautiously if offsets differ by > 30 min, or use real instant when zone matches.
      if (SUN_RE.test(poi.hours)) {
        const deviceOffsetMin = -wallDate.getTimezoneOffset();
        const poiOffsetMin = Math.round((Date.UTC(
          wallDate.getFullYear(),
          wallDate.getMonth(),
          wallDate.getDate(),
          wallDate.getHours(),
          wallDate.getMinutes(),
        ) - etaMs) / 60_000);
        if (Math.abs(deviceOffsetMin - poiOffsetMin) > 120) {
          // Far from POI timezone during pre-trip planning: sun times could shift by >2h.
          return null;
        }
      }
      const nextWall = oh.getNextChange(wallDate, horizon);
      const nextChangeMs = nextWall ? fromLocalWallDate(poi.tz, nextWall) : null;
      const comment = oh.getComment(wallDate) ?? null;
      return { isOpen, nextChangeMs, comment };
    } catch {
      return null;
    }
  }
}

/**
 * Fallback evaluator for precomputed `[startMin, endMin)` UTC epoch-minute intervals
 * (e.g., `RouteData.hoursWindow` + `Poi.open` / `Poi.openUnknown`).
 */
export class IntervalHoursEvaluator implements HoursEvaluator {
  private readonly hoursWindow?: [number, number];

  constructor(hoursWindow?: [number, number]) {
    this.hoursWindow = hoursWindow;
  }

  evaluate(poi: RoutePoi, etaMs: number): HoursEvaluation | null {
    if (!poi.open) return null;
    const min = Math.floor(etaMs / 60_000);
    if (this.hoursWindow && (min < this.hoursWindow[0] || min >= this.hoursWindow[1])) {
      return null;
    }
    if (poi.openUnknown?.some(([s, e]) => min >= s && min < e)) return null;

    for (const [s, e] of poi.open) {
      if (min >= s && min < e) {
        return { isOpen: true, nextChangeMs: e * 60_000, comment: null };
      }
      if (s > min) {
        const blockedByUnknown = poi.openUnknown?.some(([us, ue]) => us <= s && ue > min) ?? false;
        return { isOpen: false, nextChangeMs: blockedByUnknown ? null : s * 60_000, comment: null };
      }
    }
    return { isOpen: false, nextChangeMs: null, comment: null };
  }
}

export class CompositeHoursEvaluator implements HoursEvaluator {
  private readonly primary: HoursEvaluator;
  private readonly fallback: HoursEvaluator;

  constructor(primary: HoursEvaluator, fallback: HoursEvaluator) {
    this.primary = primary;
    this.fallback = fallback;
  }

  evaluate(poi: RoutePoi, etaMs: number): HoursEvaluation | null {
    return this.primary.evaluate(poi, etaMs) ?? this.fallback.evaluate(poi, etaMs);
  }
}
