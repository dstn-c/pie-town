// POST /api/changes/revert { seq } → put that field back to its value before the change.
// Refused if the field has changed again since (revert the later change first).
import { json, problem, type Env } from "../../../src/env.ts";
import type { StopRow } from "../../../src/publish.ts";
import { applyEdit, columnValue, type EditFields } from "../../../src/stop-edit.ts";

const FIELDS = new Set(["name", "hours", "hours_source", "hours_verified_at", "notes", "phone", "closed"]);

export const onRequestPost: PagesFunction<Env, any, { user: string }> = async ({ env, data, request }) => {
  const b = (await request.json().catch(() => null)) as { seq?: number } | null;
  if (!b || !Number.isInteger(b.seq)) return problem(400, "seq is required");
  const c = await env.DB.prepare("SELECT * FROM changes WHERE seq = ?").bind(b.seq).first<{ seq: number; stop_id: string; field: string; old: string | null; new: string | null; reverted_by: number | null }>();
  if (!c) return problem(404, "No such change");
  if (c.reverted_by) return problem(409, "Already reverted");
  if (!FIELDS.has(c.field)) return problem(400, `Can't revert ${c.field}`);
  const stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(c.stop_id).first<StopRow>();
  if (!stop) return problem(404, "That stop no longer exists");
  const current = stop[c.field as keyof StopRow];
  if ((current === null ? null : String(current)) !== c.new) return problem(409, `${c.field} has changed again since; revert the later change first`);
  const next = { [c.field]: columnValue(c.field, c.old) } as EditFields;
  const r = await applyEdit(env, stop, next, `moderator ${data.user} (revert of #${c.seq})`);
  const undo = await env.DB.prepare("SELECT MAX(seq) AS seq FROM changes WHERE stop_id = ?").bind(c.stop_id).first<{ seq: number }>();
  await env.DB.prepare("UPDATE changes SET reverted_by = ? WHERE seq = ?").bind(undo?.seq ?? null, c.seq).run();
  return json({ stop: r.stop, changed: r.changed });
};
