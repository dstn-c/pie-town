// Race holds (PLAN §5c, migration 0012). While a race is on, riders' fixes to stops on its route
// wait: no automatic applying (trusted riders, two-rider agreement) and moderators can only apply
// closures, which are safety information. Everyone racing sees the same stop data. After the
// window, releaseHolds() settles the held fixes the normal way (agreement pairs apply; the rest
// stay pending for a moderator).
import type { Env } from "./env.ts";
import type { StopRow } from "./publish.ts";
import { applyEdit, type EditFields } from "./stop-edit.ts";

export interface Hold { raceId: string; name: string; endsAt: string }

/** The race holding [stopId] at [now], if any. */
export async function holdFor(env: Env, stopId: string, now: Date = new Date()): Promise<Hold | null> {
  const at = now.toISOString();
  const r = await env.DB.prepare(
    `SELECT r.id, r.name, r.ends_at FROM races r
     WHERE r.starts_at <= ?2 AND r.ends_at > ?2
       AND EXISTS (SELECT 1 FROM route_stops rs WHERE rs.route_id = r.route_id AND rs.stop_id = ?1)
     ORDER BY r.ends_at DESC LIMIT 1`,
  ).bind(stopId, at).first<{ id: string; name: string; ends_at: string }>();
  return r ? { raceId: r.id, name: r.name, endsAt: r.ends_at } : null;
}

/** Safety edits a moderator may apply during a hold: closing a stop (dry water, shut store). */
export const isSafetyEdit = (next: EditFields) => next.closed === 1;

export const holdMessage = (h: Hold) =>
  `Fixes on the ${h.name} route are paused until ${h.endsAt.slice(0, 10)} while the race is on, so every racer has the same information. Yours is saved and will be checked after.`;

const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;

/** Validates a race from the admin form. */
export function validateRace(b: Record<string, unknown>): { id: string; name: string; routeId: string; startsAt: string; endsAt: string } | { error: string } {
  const id = String(b.id ?? "").trim(), name = String(b.name ?? "").trim(), routeId = String(b.routeId ?? "").trim();
  const starts = new Date(String(b.startsAt ?? "")), ends = new Date(String(b.endsAt ?? ""));
  if (!SLUG.test(id)) return { error: "id: lowercase letters, digits and dashes (e.g. tour-divide-2027)" };
  if (!name || name.length > 80) return { error: "name is required (up to 80 characters)" };
  if (!routeId) return { error: "routeId is required" };
  if (isNaN(starts.getTime()) || isNaN(ends.getTime())) return { error: "startsAt and endsAt must be dates" };
  if (ends <= starts) return { error: "endsAt must be after startsAt" };
  if (ends.getTime() - starts.getTime() > 120 * 86_400_000) return { error: "A hold can't be longer than 120 days" };
  return { id, name, routeId, startsAt: starts.toISOString(), endsAt: ends.toISOString() };
}

/**
 * For races whose window has ended: apply held fixes that two riders agreed on (same rules as
 * suggest(): distinct accounts, not closures), leave the rest pending for moderators, and mark the
 * race released. Called from the hourly cron. Returns how many fixes were applied.
 */
export async function releaseHolds(env: Env, now: Date = new Date()): Promise<number> {
  const at = now.toISOString();
  const { results: ended } = await env.DB.prepare("SELECT id, name, route_id, starts_at, ends_at FROM races WHERE ends_at <= ? AND released_at IS NULL")
    .bind(at).all<{ id: string; name: string; route_id: string; starts_at: string; ends_at: string }>();
  let applied = 0;
  for (const race of ended) {
    const { results: pairs } = await env.DB.prepare(
      `SELECT g.stop_id, g.fingerprint, MIN(g.id) AS first_id, GROUP_CONCAT(g.id) AS ids
       FROM suggestions g
       WHERE g.status = 'pending' AND g.created_at >= ?2 AND g.created_at < ?3
         AND g.stop_id IN (SELECT stop_id FROM route_stops WHERE route_id = ?1)
       GROUP BY g.stop_id, g.fingerprint
       HAVING COUNT(DISTINCT g.user_id) >= 2`,
    ).bind(race.route_id, race.starts_at, race.ends_at).all<{ stop_id: string; fingerprint: string; first_id: number; ids: string }>();
    for (const p of pairs) {
      const s = await env.DB.prepare("SELECT fields FROM suggestions WHERE id = ?").bind(p.first_id).first<{ fields: string }>();
      const stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(p.stop_id).first<StopRow>();
      if (!s || !stop) continue;
      const next = JSON.parse(s.fields) as EditFields;
      if (next.closed === 1) continue; // closures are for moderators
      await applyEdit(env, stop, next, `riders' agreement, held during the ${race.name}`, { suggestionId: p.first_id });
      const ids = p.ids.split(",").map(Number);
      await env.DB.prepare(`UPDATE suggestions SET status = 'applied', decided_at = ?, decided_by = 'agreement after race hold' WHERE id IN (${ids.map(() => "?").join(",")})`)
        .bind(at, ...ids).run();
      applied++;
    }
    await env.DB.prepare("UPDATE races SET released_at = ? WHERE id = ?").bind(at, race.id).run();
  }
  return applied;
}
