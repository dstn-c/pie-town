// GET  /api/suggestions?status=pending → riders' suggestions with the stop's current values
// POST /api/suggestions { id, action: "approve" | "reject", trust?: true, block?: true }
import { json, problem, type Env } from "../../../src/env.ts";
import { decide } from "../../../src/suggest.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const status = new URL(request.url).searchParams.get("status") ?? "pending";
  if (!["pending", "applied", "rejected", "superseded", "auto"].includes(status)) return problem(400, "bad status");
  // "auto": fixes applied without a moderator (trusted rider or two riders agreeing), last 7 days.
  const autoOnly = status === "auto";
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { results } = await env.DB.prepare(`
    SELECT g.id, g.stop_id, g.fields, g.comment, g.status, g.created_at, g.decided_by,
      s.name AS stop_name, s.category, s.hours, s.notes, s.phone, s.closed, s.tz,
      u.id AS user_id, u.tag AS user_name, u.provider AS user_provider, u.trusted, u.blocked,
      (SELECT COUNT(*) FROM suggestions x WHERE x.user_id = g.user_id AND x.status = 'applied') AS user_applied,
      (SELECT COUNT(*) FROM suggestions x WHERE x.user_id = g.user_id AND x.status = 'rejected') AS user_rejected,
      (SELECT GROUP_CONCAT(DISTINCT rs.route_id) FROM route_stops rs WHERE rs.stop_id = g.stop_id) AS routes,
      (SELECT MAX(c.seq) FROM changes c WHERE c.suggestion_id = g.id AND c.reverted_by IS NULL) AS change_seq
    FROM suggestions g JOIN stops s ON s.id = g.stop_id LEFT JOIN users u ON u.id = g.user_id
    WHERE ${autoOnly ? "g.status = 'applied' AND g.decided_by IN ('trusted', 'agreement', 'automod') AND g.decided_at > ?" : "g.status = ?"}
    ORDER BY g.id ${status === "pending" ? "ASC" : "DESC"} LIMIT 200`).bind(autoOnly ? since : status).all();
  return json({ suggestions: results });
};

export const onRequestPost: PagesFunction<Env, any, { user: string }> = async ({ env, data, request }) => {
  const b = (await request.json().catch(() => null)) as { id?: number; action?: string; trust?: boolean; block?: boolean } | null;
  if (!b || !Number.isInteger(b.id) || (b.action !== "approve" && b.action !== "reject")) return problem(400, "id and action (approve | reject) are required");
  const s = await env.DB.prepare(
    "SELECT g.user_id, u.provider AS user_provider FROM suggestions g LEFT JOIN users u ON u.id = g.user_id WHERE g.id = ?",
  ).bind(b.id).first<{ user_id: number | null; user_provider: string | null }>();
  const r = await decide(env, b.id!, b.action, `moderator ${data.user}`);
  if (s?.user_id && s.user_provider !== "system" && (b.trust || b.block)) {
    if (b.trust) await env.DB.prepare("UPDATE users SET trusted = 1 WHERE id = ?").bind(s.user_id).run();
    if (b.block) {
      const at = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET blocked = 1, trusted = 0 WHERE id = ?").bind(s.user_id),
        env.DB.prepare("UPDATE suggestions SET status = 'rejected', decided_at = ?, decided_by = ? WHERE user_id = ? AND status = 'pending'").bind(at, `moderator ${data.user} (blocked)`, s.user_id),
        env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(s.user_id),
      ]);
    }
  }
  const { status, ...rest } = r;
  return json(rest, { status });
};
