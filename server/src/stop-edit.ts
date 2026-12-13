// One place for changing a stop (PLAN §5b phase 4): moderators' edits, riders' suggestions
// once applied, and reverts all go through validateEdit + applyEdit, so every change is
// checked the same way, lands in the history, and refreshes the stop's route-file entries.
import type { Env } from "./env.ts";
import { rebuildStopFragments } from "./fragments.ts";
import { checkHours } from "./hours.ts";
import type { StopRow } from "./publish.ts";

export const SOURCES = new Set(["osm", "phone_call", "rider_report", "community_sheet"]);
export type EditFields = Partial<Pick<StopRow, "name" | "hours" | "hours_source" | "hours_verified_at" | "notes" | "phone" | "closed">>;
export type EditError = { error: string; suggestion?: string | null };

const PHONE_RE = /^[+\d\s().\-\/#,]+(?:\s*(?:ext\.?|x)\s*\d{1,6})?$/i;

/** Validates and normalizes an optional stop phone number (empty → null, or error string). */
export function normalizePhone(raw: string | null): { value: string | null } | { error: string } {
  if (raw === null) return { value: null };
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return { value: null };
  if (cleaned.length > 40) return { error: "phone: 40 characters at most" };
  const digits = cleaned.replace(/\D/g, "");
  if (!PHONE_RE.test(cleaned) || digits.length < 7 || digits.length > 20) {
    return { error: "phone: enter a valid phone number (at least 7 digits)" };
  }
  return { value: cleaned };
}

/** Body (API field names) → validated column values, or an error. Hours are normalized. */
export function validateEdit(stop: StopRow, body: Record<string, unknown>): { next: EditFields } | EditError {
  const next: EditFields = {};
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : v === null ? null : undefined);
  if ("hours" in body) {
    const h = str(body.hours);
    if (h === undefined) return { error: "hours must be a string or null" };
    if (h) {
      if (h.length > 500) return { error: "hours: 500 characters at most" };
      const c = checkHours(h, stop);
      if (c.error) return { error: `Hours not saved. ${c.error}`, suggestion: c.suggestion };
      next.hours = c.normalized ?? h;
    } else {
      next.hours = null;
    }
  }
  if ("hoursSource" in body) {
    const s = str(body.hoursSource);
    if (s !== null && (s === undefined || !SOURCES.has(s))) return { error: `hoursSource must be one of ${[...SOURCES].join(", ")}` };
    next.hours_source = s;
  }
  if ("hoursVerifiedAt" in body) {
    const d = str(body.hoursVerifiedAt);
    if (d !== null && (d === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d)))) return { error: "hoursVerifiedAt must be YYYY-MM-DD" };
    next.hours_verified_at = d || null;
  }
  if ("notes" in body) {
    const n = str(body.notes);
    if (n === undefined) return { error: "notes must be a string or null" };
    if (n && n.length > 500) return { error: "notes: 500 characters at most" };
    next.notes = n || null;
  }
  if ("phone" in body) {
    const p = str(body.phone);
    if (p === undefined) return { error: "phone must be a string or null" };
    const norm = normalizePhone(p);
    if ("error" in norm) return norm;
    next.phone = norm.value;
  }
  if ("name" in body) {
    const n = str(body.name);
    if (!n) return { error: "name can't be empty" };
    if (n.length > 200) return { error: "name: 200 characters at most" };
    next.name = n;
  }
  if ("closed" in body) {
    if (typeof body.closed !== "boolean") return { error: "closed must be true or false" };
    next.closed = body.closed ? 1 : 0;
  }
  // Editing hours without saying where they came from: the person editing is the source.
  if (next.hours !== undefined && next.hours !== stop.hours && !("hoursSource" in body)) next.hours_source = next.hours ? "phone_call" : null;
  return { next };
}

export function changedFields(stop: StopRow, next: EditFields): Array<keyof EditFields> {
  return (Object.keys(next) as Array<keyof EditFields>).filter((k) => next[k] !== stop[k]);
}

/** Writes the change, its history rows and the stop's fragments. Returns the updated stop. */
export async function applyEdit(env: Env, stop: StopRow, next: EditFields, by: string, extra: { suggestionId?: number } = {}) {
  const changed = changedFields(stop, next);
  if (changed.length === 0) return { stop, changed };
  const at = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`UPDATE stops SET ${changed.map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`)
      .bind(...changed.map((k) => next[k] as any), at, by, stop.id),
    ...changed.map((k) =>
      env.DB.prepare("INSERT INTO changes (stop_id, at, by, field, old, new, suggestion_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(stop.id, at, by, k, stop[k] === null ? null : String(stop[k]), next[k] === null ? null : String(next[k]), extra.suggestionId ?? null),
    ),
    env.DB.prepare("UPDATE routes SET changed_since = 1 WHERE id IN (SELECT route_id FROM route_stops WHERE stop_id = ?)").bind(stop.id),
  ]);
  const updated = (await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(stop.id).first<StopRow>())!;
  await rebuildStopFragments(env, updated); // precompute route-file entries so Publish stays cheap
  return { stop: updated, changed };
}

/** A change row's old value back as a column value (closed is stored as "0"/"1"). */
export function columnValue(field: string, v: string | null): string | number | null {
  if (v === null) return null;
  return field === "closed" ? Number(v) : v;
}
