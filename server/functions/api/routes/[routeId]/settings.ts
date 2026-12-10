// PATCH /api/routes/:routeId/settings { autoPublish: boolean } → turn auto-publish on or off.
import { json, problem, type Env } from "../../../../src/env.ts";

export const onRequestPatch: PagesFunction<Env> = async ({ env, params, request }) => {
  const b = (await request.json().catch(() => null)) as { autoPublish?: unknown } | null;
  if (!b || typeof b.autoPublish !== "boolean") return problem(400, "autoPublish must be true or false");
  const r = await env.DB.prepare("UPDATE routes SET auto_publish = ? WHERE id = ?").bind(b.autoPublish ? 1 : 0, String(params.routeId)).run();
  if (!r.meta.changes) return problem(404, `No route ${params.routeId}`);
  return json({ ok: true, autoPublish: b.autoPublish });
};
