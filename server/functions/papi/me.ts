// GET    /papi/me → the signed-in rider and their routes
// DELETE /papi/me → delete the account: disconnect Strava, delete their routes (built from
//                   their Strava/GPX tracks) and sessions. Shared stops stay.
import { json, type Env } from "../../src/env.ts";
import { riderStats } from "../../src/gamification.ts";
import { deleteRouteStatements } from "../../src/owned.ts";
import { cookie, SESSION_COOKIE, type SessionUser } from "../../src/session.ts";
import { deauthorize, stravaBase } from "../../src/strava.ts";

export const onRequestGet: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  const [{ results }, stats] = await Promise.all([
    env.DB.prepare(`
      SELECT r.id, r.name, r.race_start, r.race_days, r.current_version, r.changed_since, r.length_mi, r.created_at,
        (SELECT COUNT(DISTINCT rs.stop_id) FROM route_stops rs WHERE rs.route_id = r.id) AS stops,
        (SELECT generated_at FROM route_versions v WHERE v.route_id = r.id ORDER BY version DESC LIMIT 1) AS published_at
      FROM routes r WHERE r.owner_id = ? ORDER BY r.created_at DESC`).bind(data.user.id).all(),
    riderStats(env, data.user.id, data.user.trusted === 1),
  ]);
  const base = new URL(request.url).origin;
  return json({
    user: { tag: data.user.tag, provider: data.user.provider, trusted: data.user.trusted === 1 },
    stats,
    routes: results.map((r: any) => ({ ...r, updateUrl: `${base}/${r.id}/latest.json` })),
  });
};

export const onRequestDelete: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  const u = data.user;
  if (u.provider === "strava") await deauthorize(env, stravaBase(env, request.url), u);
  const { results } = await env.DB.prepare("SELECT id FROM routes WHERE owner_id = ?").bind(u.id).all<{ id: string }>();
  await env.DB.batch([
    ...results.flatMap((r) => deleteRouteStatements(env, r.id)),
    // History keeps their fixes (they describe the place) but not their tag.
    env.DB.prepare("UPDATE changes SET by = replace(by, ?1, ?2) WHERE instr(by, ?1) > 0").bind(`${u.tag} (#${u.id})`, `Rider #${u.id}`),
    env.DB.prepare("UPDATE stops SET updated_by = replace(updated_by, ?1, ?2) WHERE instr(updated_by, ?1) > 0").bind(`${u.tag} (#${u.id})`, `Rider #${u.id}`),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id),
  ]);
  return json({ ok: true, deletedRoutes: results.length }, { headers: { "set-cookie": cookie(SESSION_COOKIE, "", { maxAge: 0 }) } });
};
