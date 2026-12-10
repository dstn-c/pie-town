// Per-rider daily budgets (security review 2026-12-10): one account can't burn the free D1
// write quota or Pie Town's Strava API limit for everyone. Generous for real use: a Tour
// Divide import is ~90 import calls; a rider adds a handful of routes a day at most.
import type { Env } from "./env.ts";

export const DAILY: Record<string, number> = {
  import: 500,   // POST /papi/routes/:id/import (one map area each)
  prepare: 300,  // POST /papi/routes/:id/prepare
  publish: 60,
  route: 20,     // new routes
  strava: 300,   // Strava API calls (route list pages, GPX downloads)
};

/** Counts one use; false when the rider is over today's budget for that kind. */
export async function spend(env: Env, userId: number, kind: keyof typeof DAILY, now = new Date()): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);
  const r = await env.DB.prepare(
    "INSERT INTO usage (user_id, day, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT(user_id, day, kind) DO UPDATE SET n = n + 1 RETURNING n",
  ).bind(userId, day, kind).first<{ n: number }>();
  if (Math.random() < 0.01) {
    const old = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
    await env.DB.prepare("DELETE FROM usage WHERE day < ?").bind(old).run();
  }
  return (r?.n ?? 0) <= DAILY[kind];
}

export const overBudget = (kind: string) =>
  `That's today's limit for ${kind === "strava" ? "Strava requests" : kind + " requests"}; please try again tomorrow.`;
