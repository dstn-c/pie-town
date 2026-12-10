// Auto-publish (PLAN §5b phase 4): approved fixes reach Karoos without anyone pressing
// Publish. A scheduled Worker (cron/) calls POST /internal/autopublish repeatedly; each call
// does ONE small step, so it stays inside Workers Free's 10 ms CPU per request:
//   - prepare a batch of a due route's missing stop entries, or
//   - publish it once nothing is missing.
// A route is due when it has unpublished changes, auto_publish is on, and it has been quiet
// for QUIET_MINUTES (so a moderator's editing session goes out as one version, not twenty).
// A rider's route is never published for the first time automatically: that's the rider's call.
import type { Env } from "./env.ts";
import { prepareRoute } from "./fragments.ts";
import { NeedsPrepare, publishRoute } from "./publish.ts";

export const QUIET_MINUTES = 30;

export async function dueRoutes(env: Env, now = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - QUIET_MINUTES * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const { results } = await env.DB.prepare(
    `SELECT id FROM routes r WHERE changed_since = 1 AND auto_publish = 1 AND (changed_at IS NULL OR changed_at <= ?)
       AND (r.owner_id IS NULL OR r.current_version > 0)  -- riders publish a route the first time themselves
       AND EXISTS (SELECT 1 FROM route_stops rs WHERE rs.route_id = r.id)
     ORDER BY changed_at`,
  ).bind(cutoff).all<{ id: string }>();
  return results.map((r) => r.id);
}

export type Step =
  | { action: "idle" }
  | { action: "prepared"; routeId: string; remaining: number; more: true }
  | { action: "published"; routeId: string; version: number; changed: number; removed: number; more: boolean };

/** One step of work on the first due route. `more` = call again. */
export async function autopublishStep(env: Env, origin: string, now = new Date()): Promise<Step> {
  const due = await dueRoutes(env, now);
  const routeId = due[0];
  if (!routeId) return { action: "idle" };
  try {
    const r = await publishRoute(env, routeId, origin, "auto-publish");
    return { action: "published", routeId, version: r.version, changed: r.changed, removed: r.removed, more: due.length > 1 };
  } catch (e) {
    if (!(e instanceof NeedsPrepare)) throw e;
    const p = await prepareRoute(env, routeId);
    return { action: "prepared", routeId, remaining: p.remaining, more: true };
  }
}

/** Constant-time comparison of the shared cron secret. */
export function secretMatches(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected || expected.length < 32) return false;
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
