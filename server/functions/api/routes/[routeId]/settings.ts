// PATCH /api/routes/:routeId/settings { autoPublish?: boolean, listed?: boolean }
//   autoPublish: publish changes automatically; listed: show the route on the public Races page.
import { json, problem, type Env } from "../../../../src/env.ts";

export const onRequestPatch: PagesFunction<Env> = async ({ env, params, request }) => {
  const b = (await request.json().catch(() => null)) as { autoPublish?: unknown; listed?: unknown } | null;
  if (!b || (b.autoPublish === undefined && b.listed === undefined)) return problem(400, "Send autoPublish and/or listed");
  for (const k of ["autoPublish", "listed"] as const) {
    if (b[k] !== undefined && typeof b[k] !== "boolean") return problem(400, `${k} must be true or false`);
  }
  const sets: string[] = [];
  const binds: number[] = [];
  if (b.autoPublish !== undefined) { sets.push("auto_publish = ?"); binds.push(b.autoPublish ? 1 : 0); }
  if (b.listed !== undefined) { sets.push("listed = ?"); binds.push(b.listed ? 1 : 0); }
  const r = await env.DB.prepare(`UPDATE routes SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, String(params.routeId)).run();
  if (!r.meta.changes) return problem(404, `No route ${params.routeId}`);
  return json({ ok: true, ...(b.autoPublish !== undefined && { autoPublish: b.autoPublish }), ...(b.listed !== undefined && { listed: b.listed }) });
};
