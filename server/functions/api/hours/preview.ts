// POST /api/hours/preview {hours, tz, lat, lon, from?: YYYY-MM-DD, days?: 1..14}
// → whether the hours parse, and the open / unknown spans for the next days in local time.
import { json, problem, type Env } from "../../../src/env.ts";
import { checkHours, expand, isValidZone, raceWindow } from "../../../src/hours.ts";
import { wallToUtcMs } from "../../../../tools/prep/src/hours-expand.ts";

export const onRequestPost: PagesFunction<Env> = async ({ request }) => {
  const b = (await request.json().catch(() => null)) as Record<string, any> | null;
  if (!b || typeof b.hours !== "string" || typeof b.tz !== "string" || !isValidZone(b.tz)) return problem(400, "hours, tz, lat and lon are required");
  const where = { lat: Number(b.lat), lon: Number(b.lon), tz: b.tz as string };
  const c = checkHours(b.hours, where);
  if (c.error) return json({ ok: false, error: c.error, suggestion: c.suggestion });
  const from = typeof b.from === "string" ? b.from : new Date().toISOString().slice(0, 10);
  const days = Math.min(14, Math.max(1, Number(b.days) || 7));
  let window;
  try {
    window = raceWindow(from, days);
  } catch (e) {
    return problem(400, (e as Error).message);
  }
  // Start at local midnight of `from` and end at local midnight `days` later (race windows
  // start at 00:00 UTC, which is the evening before in the Americas).
  const [y, m, d] = from.split("-").map(Number);
  const startMin = Math.round(wallToUtcMs(where.tz, Date.UTC(y, m - 1, d)) / 60_000);
  const endMin = Math.round(wallToUtcMs(where.tz, Date.UTC(y, m - 1, d + days)) / 60_000);
  window = { start: startMin, end: endMin };
  const r = expand(b.hours, where, window);
  const local = new Intl.DateTimeFormat("en-US", { timeZone: where.tz, weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const fmt = (spans: Array<[number, number]>) => spans.map(([s, e]) => [local.format(new Date(s * 60_000)), local.format(new Date(e * 60_000))]);
  return json({ ok: true, open: fmt(r.open), unknown: fmt(r.openUnknown) });
};
