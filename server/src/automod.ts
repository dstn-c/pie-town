// Risk-based auto-moderator for rider stop suggestions.
//
// Low-risk additive fixes (filling in missing hours, phone, or clean short notes) and
// stale-hours updates from established riders apply immediately (decided_by = 'automod'),
// while high-risk edits (closures, deletions, recently verified overwrites, suspicious
// text/URLs, anomalous hours, or burst submissions) stay pending for /admin/ review.
// Every auto-applied fix is logged in `changes` and visible for 7 days in /admin/ with one-click Undo.
import type { Env } from "./env.ts";
import type { StopRow } from "./publish.ts";
import type { EditFields } from "./stop-edit.ts";

export const AUTOMOD_HOURLY_BURST_LIMIT = 10;
export const AUTOMOD_RECENT_VERIFIED_DAYS = 180;
export const AUTOMOD_ESTABLISHED_AGE_DAYS = 3;
export const AUTOTRUST_MIN_STOPS = 5;
export const AUTOTRUST_MIN_AGE_DAYS = 3;

const URL_OR_EMAIL_RE = /(?:https?:\/\/|www\.|mailto:|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b[a-z0-9-]+\.(?:com|net|org|io|co|biz|info|xyz|ru|cn|bike|app|shop)\b)/i;
const PROFANITY_RE = /\b(?:fuck\w*|bullshit\w*|shit\w*|bitch\w*|asshole\w*|cunt\w*|dick\w*|bastard\w*|slut\w*|whore\w*|faggot\w*|nigger\w*|retard\w*|viagra|cialis|casino|crypto\s*scam|buy\s+now)\b/i;
const DAY_ORDER = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;

export interface AutomodVerdict {
  allow: boolean;
  reasons: string[];
}

function expandDays(spec: string): Set<string> {
  const out = new Set<string>();
  for (const part of spec.split(",")) {
    const t = part.trim();
    const m = /^(Mo|Tu|We|Th|Fr|Sa|Su)-(Mo|Tu|We|Th|Fr|Sa|Su)$/.exec(t);
    if (m) {
      const a = DAY_ORDER.indexOf(m[1] as (typeof DAY_ORDER)[number]);
      const b = DAY_ORDER.indexOf(m[2] as (typeof DAY_ORDER)[number]);
      if (a <= b) {
        for (let i = a; i <= b; i++) out.add(DAY_ORDER[i]);
      } else {
        for (let i = a; i < DAY_ORDER.length; i++) out.add(DAY_ORDER[i]);
        for (let i = 0; i <= b; i++) out.add(DAY_ORDER[i]);
      }
    } else if ((DAY_ORDER as readonly string[]).includes(t)) {
      out.add(t);
    }
  }
  return out;
}

/** Checks normalized OSM opening_hours for common spam or scraping glitches. */
export function hoursQualityIssues(hours: string): string[] {
  const s = hours.trim();
  if (!s) return [];
  if (s === "24/7") return [];
  const issues: string[] = [];
  if (/"/.test(s) || /&[#a-z0-9]+;/i.test(s)) {
    issues.push("hours contain quoted prose or HTML entities");
    return issues;
  }
  if (!/\d{1,2}:\d{2}/.test(s)) {
    issues.push("hours have no concrete open/close times");
    return issues;
  }
  const days = new Set<string>();
  const durations: number[] = [];
  let parsedAny = false;
  for (const rule of s.split(";")) {
    const r = rule.trim();
    if (!r || /\boff\b|\bclosed\b/i.test(r)) continue;
    const m = /^(?:[A-Za-z]{3}(?:-[A-Za-z]{3})?\s+)?([A-Za-z,-]+)\s+(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(r);
    if (!m) continue;
    parsedAny = true;
    for (const d of expandDays(m[1])) days.add(d);
    const start = Number(m[2]) * 60 + Number(m[3]);
    const end = Number(m[4]) * 60 + Number(m[5]);
    const dur = end > start ? end - start : 1440 - start + end;
    durations.push(dur);
  }
  if (parsedAny) {
    if (days.size === 1) issues.push("hours only cover 1 day of the week");
    if (durations.length > 0 && durations.every((d) => d > 0 && d <= 120)) {
      issues.push("all open windows are 2 hours or less");
    }
  }
  return issues;
}

/** Checks optional rider notes for URLs, spam, profanity, or ALL-CAPS shouting. */
export function notesQualityIssues(notes: string): string[] {
  const s = notes.trim();
  if (!s) return [];
  const issues: string[] = [];
  if (s.length > 200) issues.push("note longer than 200 chars");
  if (URL_OR_EMAIL_RE.test(s)) issues.push("note contains a link or email");
  if (PROFANITY_RE.test(s)) issues.push("note flagged by spam/profanity filter");
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 12) {
    const upper = letters.replace(/[^A-Z]/g, "").length;
    if (upper / letters.length > 0.8) issues.push("note is mostly uppercase");
  }
  return issues;
}

/** Pure risk classifier for a validated rider edit (independent of DB). */
export function classifyEditRisk(opts: {
  stop: StopRow;
  next: EditFields;
  now: Date;
  accountAgeDays: number;
  recentRejections: number;
  recentAutomodCount: number;
}): AutomodVerdict {
  const { stop, next, now, accountAgeDays, recentRejections, recentAutomodCount } = opts;
  const reasons: string[] = [];

  if (next.closed === 1) reasons.push("closure requires moderator");
  if (next.closed === 0 && stop.closed === 1) reasons.push("reopening closed stop requires moderator");

  if ("hours" in next && stop.hours && !next.hours) reasons.push("clearing existing hours requires moderator");
  if ("phone" in next && stop.phone && !next.phone) reasons.push("clearing existing phone requires moderator");
  if ("notes" in next && stop.notes && !next.notes) reasons.push("clearing existing note requires moderator");

  if ("hours" in next && next.hours) {
    reasons.push(...hoursQualityIssues(next.hours));
    if (stop.hours && next.hours !== stop.hours) {
      const verifiedMs = stop.hours_verified_at ? Date.parse(stop.hours_verified_at) : NaN;
      const verifiedRecently =
        Number.isFinite(verifiedMs) &&
        now.getTime() - verifiedMs < AUTOMOD_RECENT_VERIFIED_DAYS * 86_400_000;
      if (verifiedRecently) {
        reasons.push("overwriting recently verified hours requires moderator");
      } else if (accountAgeDays < AUTOMOD_ESTABLISHED_AGE_DAYS) {
        reasons.push("overwriting existing hours requires established account");
      }
    }
  }

  if ("phone" in next && next.phone && stop.phone && next.phone !== stop.phone) {
    if (accountAgeDays < AUTOMOD_ESTABLISHED_AGE_DAYS) {
      reasons.push("changing existing phone requires established account");
    }
  }

  if ("notes" in next && next.notes) {
    reasons.push(...notesQualityIssues(next.notes));
    if (stop.notes && next.notes !== stop.notes && accountAgeDays < AUTOMOD_ESTABLISHED_AGE_DAYS) {
      reasons.push("overwriting existing note requires established account");
    }
  }

  if (recentRejections > 0) reasons.push("rider has a recent rejected suggestion");
  if (recentAutomodCount >= AUTOMOD_HOURLY_BURST_LIMIT) reasons.push("hourly auto-mod burst limit reached");

  return { allow: reasons.length === 0, reasons };
}

/** Reads whether global auto-moderation is enabled (defaults to true if unset). */
export async function isAutomodEnabled(env: Env): Promise<boolean> {
  try {
    const row = await env.DB.prepare("SELECT value FROM site_settings WHERE key = 'automod_enabled'")
      .first<{ value: string }>();
    return row ? row.value !== "0" : true;
  } catch {
    return true;
  }
}

export async function setAutomodEnabled(env: Env, enabled: boolean, by: string): Promise<void> {
  const at = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO site_settings (key, value, updated_at, updated_by)
     VALUES ('automod_enabled', ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  )
    .bind(enabled ? "1" : "0", at, by)
    .run();
}

/**
 * Evaluates whether a rider's suggestion can be safely auto-applied right now.
 */
export async function evaluateAutomod(
  env: Env,
  userId: number,
  stop: StopRow,
  next: EditFields,
  now: Date = new Date(),
): Promise<AutomodVerdict> {
  if (!(await isAutomodEnabled(env))) {
    return { allow: false, reasons: ["auto-mod is paused"] };
  }
  const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const [userRow, rejRow, burstRow] = await Promise.all([
    env.DB.prepare("SELECT created_at, blocked FROM users WHERE id = ?")
      .bind(userId)
      .first<{ created_at: string; blocked: number }>(),
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM suggestions WHERE user_id = ? AND status = 'rejected' AND COALESCE(decided_at, created_at) > ?",
    )
      .bind(userId, monthAgo)
      .first<{ n: number }>(),
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM suggestions WHERE user_id = ? AND status = 'applied' AND decided_by = 'automod' AND decided_at > ?",
    )
      .bind(userId, hourAgo)
      .first<{ n: number }>(),
  ]);

  if (!userRow || userRow.blocked === 1) {
    return { allow: false, reasons: ["account not eligible"] };
  }
  const createdMs = Date.parse(userRow.created_at);
  const accountAgeDays = Number.isFinite(createdMs) ? Math.max(0, (now.getTime() - createdMs) / 86_400_000) : 0;

  return classifyEditRisk({
    stop,
    next,
    now,
    accountAgeDays,
    recentRejections: Number(rejRow?.n ?? 0),
    recentAutomodCount: Number(burstRow?.n ?? 0),
  });
}

/**
 * Automatically promotes a human rider to `trusted = 1` once they have:
 * - account age >= AUTOTRUST_MIN_AGE_DAYS (3 days)
 * - >= AUTOTRUST_MIN_STOPS (5) distinct applied stops
 * - 0 rejected suggestions ever
 */
export async function maybeAutoTrust(env: Env, userId: number | null, now: Date = new Date()): Promise<boolean> {
  if (!userId) return false;
  const user = await env.DB.prepare(
    "SELECT id, provider, created_at, trusted, blocked FROM users WHERE id = ?",
  )
    .bind(userId)
    .first<{ id: number; provider: string; created_at: string; trusted: number; blocked: number }>();
  if (!user || user.trusted === 1 || user.blocked === 1 || user.provider === "system") return false;

  const createdMs = Date.parse(user.created_at);
  if (!Number.isFinite(createdMs) || now.getTime() - createdMs < AUTOTRUST_MIN_AGE_DAYS * 86_400_000) {
    return false;
  }

  const stats = await env.DB.prepare(`
    SELECT
      COUNT(DISTINCT CASE WHEN status = 'applied' THEN stop_id END) AS stops_fixed,
      SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected
    FROM suggestions
    WHERE user_id = ?
  `)
    .bind(userId)
    .first<{ stops_fixed: number | null; rejected: number | null }>();

  if (Number(stats?.rejected ?? 0) > 0) return false;
  if (Number(stats?.stops_fixed ?? 0) < AUTOTRUST_MIN_STOPS) return false;

  await env.DB.prepare("UPDATE users SET trusted = 1 WHERE id = ? AND blocked = 0").bind(userId).run();
  return true;
}
