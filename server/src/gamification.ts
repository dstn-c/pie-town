// Rider contribution milestones, personal stats, and anonymous leaderboard.
// Only applied (verified) suggestions count, keyed by distinct stops fixed so
// repeat edits to the same stop cannot farm points.
import type { Env } from "./env.ts";

export interface MilestoneTier {
  id: string;
  label: string;
  minStops: number;
}

export const TIERS: readonly MilestoneTier[] = [
  { id: "newcomer", label: "New Scout", minStops: 0 },
  { id: "scout", label: "Scout", minStops: 1 },
  { id: "hero", label: "Resupply Hero", minStops: 5 },
  { id: "angel", label: "Trail Angel", minStops: 15 },
  { id: "legend", label: "Pie Town Legend", minStops: 50 },
];

export interface TierProgress {
  tier: MilestoneTier;
  nextTier: MilestoneTier | null;
  remainingToNext: number;
}

export function tierFor(stopsFixed: number): TierProgress {
  const n = Math.max(0, Math.floor(stopsFixed));
  let idx = 0;
  for (let i = 0; i < TIERS.length; i++) {
    if (n >= TIERS[i].minStops) idx = i;
  }
  const tier = TIERS[idx];
  const nextTier = idx + 1 < TIERS.length ? TIERS[idx + 1] : null;
  return {
    tier,
    nextTier,
    remainingToNext: nextTier ? Math.max(0, nextTier.minStops - n) : 0,
  };
}

export interface RiderStats {
  stopsFixed: number;
  appliedFixes: number;
  pendingFixes: number;
  rank: number | null;
  trusted: boolean;
  tier: string;
  tierId: string;
  nextTier: string | null;
  nextTierMin: number | null;
  remainingToNext: number;
}

export interface LeaderboardEntry {
  rank: number;
  tag: string;
  stopsFixed: number;
  appliedFixes: number;
  tier: string;
  tierId: string;
  trusted: boolean;
}

export interface LeaderboardTotals {
  stopsFixed: number;
  appliedFixes: number;
  contributors: number;
}

export interface LeaderboardResponse {
  leaders: LeaderboardEntry[];
  totals: LeaderboardTotals;
}

export async function riderStats(env: Env, userId: number, trusted: boolean): Promise<RiderStats> {
  const [counts, rankRow] = await Promise.all([
    env.DB.prepare(`
      SELECT
        COUNT(DISTINCT CASE WHEN status = 'applied' THEN stop_id END) AS stops_fixed,
        SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END) AS applied_fixes,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_fixes
      FROM suggestions
      WHERE user_id = ?
    `).bind(userId).first<{ stops_fixed: number | null; applied_fixes: number | null; pending_fixes: number | null }>(),
    env.DB.prepare(`
      WITH scores AS (
        SELECT g.user_id,
               COUNT(DISTINCT g.stop_id) AS stops_fixed,
               COUNT(*) AS applied_fixes,
               MIN(COALESCE(g.decided_at, g.created_at)) AS first_at
        FROM suggestions g
        JOIN users u ON u.id = g.user_id
        WHERE g.status = 'applied' AND u.blocked = 0 AND u.provider != 'system' AND u.tag IS NOT NULL
        GROUP BY g.user_id
      ),
      me AS (
        SELECT stops_fixed, applied_fixes, first_at FROM scores WHERE user_id = ?
      )
      SELECT CASE WHEN EXISTS (SELECT 1 FROM me) THEN
        1 + (SELECT COUNT(*) FROM scores s, me
             WHERE s.stops_fixed > me.stops_fixed
                OR (s.stops_fixed = me.stops_fixed AND s.applied_fixes > me.applied_fixes)
                OR (s.stops_fixed = me.stops_fixed AND s.applied_fixes = me.applied_fixes AND s.first_at < me.first_at))
      ELSE NULL END AS rank
    `).bind(userId).first<{ rank: number | null }>(),
  ]);

  const stopsFixed = Number(counts?.stops_fixed ?? 0);
  const appliedFixes = Number(counts?.applied_fixes ?? 0);
  const pendingFixes = Number(counts?.pending_fixes ?? 0);
  const prog = tierFor(stopsFixed);

  return {
    stopsFixed,
    appliedFixes,
    pendingFixes,
    rank: rankRow?.rank ?? null,
    trusted,
    tier: prog.tier.label,
    tierId: prog.tier.id,
    nextTier: prog.nextTier?.label ?? null,
    nextTierMin: prog.nextTier?.minStops ?? null,
    remainingToNext: prog.remainingToNext,
  };
}

export async function leaderboard(env: Env, limit = 15): Promise<LeaderboardResponse> {
  const cap = Math.max(1, Math.min(50, Math.floor(limit)));
  const [rows, totalsRow] = await Promise.all([
    env.DB.prepare(`
      SELECT u.tag, u.trusted,
             COUNT(DISTINCT g.stop_id) AS stops_fixed,
             COUNT(*) AS applied_fixes,
             MIN(COALESCE(g.decided_at, g.created_at)) AS first_at
      FROM suggestions g
      JOIN users u ON u.id = g.user_id
      WHERE g.status = 'applied' AND u.blocked = 0 AND u.provider != 'system' AND u.tag IS NOT NULL
      GROUP BY g.user_id
      ORDER BY stops_fixed DESC, applied_fixes DESC, first_at ASC
      LIMIT ?
    `).bind(cap).all<{ tag: string; trusted: number; stops_fixed: number; applied_fixes: number }>(),
    env.DB.prepare(`
      SELECT
        COUNT(DISTINCT g.stop_id) AS stops_fixed,
        COUNT(*) AS applied_fixes,
        COUNT(DISTINCT g.user_id) AS contributors
      FROM suggestions g
      JOIN users u ON u.id = g.user_id
      WHERE g.status = 'applied' AND u.blocked = 0 AND u.provider != 'system'
    `).first<{ stops_fixed: number | null; applied_fixes: number | null; contributors: number | null }>(),
  ]);

  const leaders: LeaderboardEntry[] = (rows.results ?? []).map((r, i) => {
    const stopsFixed = Number(r.stops_fixed);
    const prog = tierFor(stopsFixed);
    return {
      rank: i + 1,
      tag: r.tag,
      stopsFixed,
      appliedFixes: Number(r.applied_fixes),
      tier: prog.tier.label,
      tierId: prog.tier.id,
      trusted: r.trusted === 1,
    };
  });

  return {
    leaders,
    totals: {
      stopsFixed: Number(totalsRow?.stops_fixed ?? 0),
      appliedFixes: Number(totalsRow?.applied_fixes ?? 0),
      contributors: Number(totalsRow?.contributors ?? 0),
    },
  };
}
