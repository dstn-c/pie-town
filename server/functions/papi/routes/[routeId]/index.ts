// DELETE /papi/routes/:routeId → delete one of the rider's routes (it leaves the Karoo
// route list; Karoos that downloaded it keep their copy). Shared stops stay.
import { json, problem, type Env } from "../../../../src/env.ts";
import { deleteRouteStatements, ownedRoute } from "../../../../src/owned.ts";
import type { SessionUser } from "../../../../src/session.ts";

export const onRequestDelete: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, params }) => {
  const routeId = String(params.routeId);
  if (!(await ownedRoute(env, routeId, data.user.id))) return problem(404, "No such route of yours");
  await env.DB.batch(deleteRouteStatements(env, routeId));
  return json({ ok: true });
};
