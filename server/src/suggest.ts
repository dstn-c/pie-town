// Riders' suggestions for shared stops (PLAN §5b phase 4). A suggestion is applied when:
//   - the rider is trusted (a moderator marked them), or
//   - a second rider independently suggests the same thing, or
//   - a moderator approves it on the admin page.
// Otherwise it waits. Every applied change is in the stop's history and can be reverted.
import { evaluateAutomod, maybeAutoTrust } from "./automod.ts";
import { holdFor, holdMessage, isSafetyEdit } from "./races.ts";
import type { Env } from "./env.ts";
import { sha256Hex, type StopRow } from "./publish.ts";
import type { SessionUser } from "./session.ts";
import { applyEdit, changedFields, validateEdit, type EditError, type EditFields } from "./stop-edit.ts";

export const SUGGEST_DAILY_LIMIT = 100;
export const AGREE_MIN_AGE_DAYS = 3;
const RIDER_SOURCES = new Set(["phone_call", "rider_report"]);
const CONTENT: Array<keyof EditFields> = ["hours", "notes", "phone", "closed"];

export type Rider = SessionUser;

export const riderLabel = (u: { id: number; tag: string | null }) => `${u.tag ?? "Rider"} (#${u.id})`;

/** Same content → same fingerprint (notes compared without case or extra spaces; phone by digits). */
export async function fingerprint(stopId: string, next: EditFields): Promise<string> {
  const c: Record<string, unknown> = {};
  for (const k of CONTENT) {
    if (k in next) {
      if (k === "notes" && next.notes) c[k] = next.notes.toLowerCase().replace(/\s+/g, " ");
      else if (k === "phone" && next.phone) c[k] = next.phone.replace(/[^\d+]/g, "");
      else c[k] = next[k];
    }
  }
  return sha256Hex(stopId + "\n" + JSON.stringify(c, Object.keys(c).sort()));
}

/** Rider body → the edit to propose. Only hours, notes, phone and closed; the source is how they know. */
export function riderEdit(stop: StopRow, body: Record<string, unknown>, today: string): { next: EditFields; comment: string | null } | EditError {
  const e: Record<string, unknown> = {};
  for (const k of ["hours", "notes", "phone", "closed"]) if (k in body) e[k] = body[k];
  if ("hours" in body) {
    const src = body.source ?? "rider_report";
    if (typeof src !== "string" || !RIDER_SOURCES.has(src)) return { error: "source must be phone_call or rider_report" };
    e.hoursSource = body.hours ? src : null;
    e.hoursVerifiedAt = body.hours ? today : null;
  }
  const comment = typeof body.comment === "string" ? body.comment.trim().slice(0, 300) || null : null;
  const v = validateEdit(stop, e);
  if ("error" in v) return v;
  if (!CONTENT.some((k) => changedFields(stop, v.next).includes(k))) return { error: "Nothing to change: that's what Pie Town already has" };
  return { next: v.next, comment };
}

export async function suggest(env: Env, user: Rider, stop: StopRow, body: Record<string, unknown>) {
  const now = new Date();
  // "Verified today" in the stop's own time zone (an evening call in Colorado is still today there).
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: stop.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const r = riderEdit(stop, body, today);
  if ("error" in r) return { error: r.error, suggestion: r.suggestion, status: 400 };
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM suggestions WHERE user_id = ? AND created_at > ?").bind(user.id, since).first<{ n: number }>();
  if ((recent?.n ?? 0) >= SUGGEST_DAILY_LIMIT) return { error: `That's ${SUGGEST_DAILY_LIMIT} suggestions today; please try again tomorrow`, status: 429 };

  const fp = await fingerprint(stop.id, r.next);
  const at = now.toISOString();
  const [, ins] = await env.DB.batch([
    env.DB.prepare("UPDATE suggestions SET status = 'superseded', decided_at = ? WHERE stop_id = ? AND user_id = ? AND status = 'pending'").bind(at, stop.id, user.id),
    env.DB.prepare("INSERT INTO suggestions (stop_id, user_id, fields, fingerprint, comment, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
      .bind(stop.id, user.id, JSON.stringify(r.next), fp, r.comment, at),
  ]);
  const id = (ins.results[0] as { id: number }).id;

  // A race is on along this stop's route: save, don't apply (src/races.ts).
  const hold = await holdFor(env, stop.id, now);
  if (hold) return { status: 200, result: "pending" as const, id, held: { race: hold.name, until: hold.endsAt, message: holdMessage(hold) } };

  let reason: string | null = null;
  let partner: number | null = null;
  if (user.trusted) reason = "trusted";
  else if (r.next.closed !== 1) {
    // Two riders agreeing applies a fix without a moderator, but only between accounts at
    // least AGREE_MIN_AGE_DAYS old (one person with two fresh Strava accounts can't do it),
    // and never to close a stop: closing removes it from every route, so a moderator decides.
    const oldEnough = new Date(now.getTime() - AGREE_MIN_AGE_DAYS * 86_400_000).toISOString();
    const other = await env.DB.prepare(
      `SELECT g.id FROM suggestions g JOIN users u ON u.id = g.user_id, users me ON me.id = ?3
       WHERE g.stop_id = ?1 AND g.fingerprint = ?2 AND g.status = 'pending' AND g.user_id != ?3
         AND u.created_at <= ?4 AND me.created_at <= ?4
       ORDER BY g.id LIMIT 1`,
    ).bind(stop.id, fp, user.id, oldEnough).first<{ id: number }>();
    if (other) { reason = "agreement"; partner = other.id; }
    else {
      const verdict = await evaluateAutomod(env, user.id, stop, r.next, now);
      if (verdict.allow) reason = "automod";
    }
  }
  if (!reason) return { status: 200, result: "pending" as const, id };

  const suffix = reason === "agreement"
    ? ", confirmed by a second rider"
    : reason === "automod"
      ? " (auto-moderated)"
      : "";
  const applied = await applyEdit(env, stop, r.next, riderLabel(user) + suffix, { suggestionId: id });
  await env.DB.prepare(`UPDATE suggestions SET status = 'applied', decided_at = ?, decided_by = ? WHERE id IN (?, ?)`).bind(at, reason, id, partner ?? id).run();
  await maybeAutoTrust(env, user.id, now);
  return { status: 200, result: "applied" as const, reason, id, stop: applied.stop };
}

/** Moderator decision on a pending suggestion. */
export async function decide(env: Env, id: number, action: "approve" | "reject", by: string) {
  const s = await env.DB.prepare("SELECT * FROM suggestions WHERE id = ?").bind(id).first<{ id: number; stop_id: string; user_id: number | null; fields: string; status: string }>();
  if (!s) return { error: "No such suggestion", status: 404 };
  if (s.status !== "pending") return { error: `Already ${s.status}`, status: 409 };
  const at = new Date().toISOString();
  if (action === "reject") {
    await env.DB.prepare("UPDATE suggestions SET status = 'rejected', decided_at = ?, decided_by = ? WHERE id = ?").bind(at, by, id).run();
    return { status: 200, result: "rejected" as const };
  }
  const stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(s.stop_id).first<StopRow>();
  if (!stop) return { error: "That stop no longer exists", status: 404 };
  const user = s.user_id ? await env.DB.prepare("SELECT id, tag, provider FROM users WHERE id = ?").bind(s.user_id).first<{ id: number; tag: string | null; provider: string }>() : null;
  const next = JSON.parse(s.fields) as EditFields;
  const hold = await holdFor(env, stop.id);
  if (hold && !isSafetyEdit(next)) return { error: `Held: ${holdMessage(hold)} Only closures can be applied during the race.`, status: 409 };
  const origin = user
    ? (user.provider === "system" ? "from automated website import" : `suggested by ${riderLabel(user)}`)
    : "suggested by a deleted rider account";
  const applied = await applyEdit(env, stop, next, `${by}, ${origin}`, { suggestionId: id });
  // Other riders' pending suggestions with the same content are settled too.
  await env.DB.prepare(`UPDATE suggestions SET status = 'applied', decided_at = ?, decided_by = ? WHERE id = ? OR (stop_id = ? AND status = 'pending' AND fingerprint = (SELECT fingerprint FROM suggestions WHERE id = ?))`)
    .bind(at, by, id, s.stop_id, id).run();
  await maybeAutoTrust(env, s.user_id);
  return { status: 200, result: "applied" as const, changed: applied.changed };
}
