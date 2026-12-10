import { overBudget, spend } from "../../../../src/budget.ts";
import { json, problem, type Env } from "../../../../src/env.ts";
import { ownedRoute } from "../../../../src/owned.ts";
import { NeedsPrepare, publicBase, publishRoute } from "../../../../src/publish.ts";
import type { SessionUser } from "../../../../src/session.ts";

/** POST /papi/routes/:routeId/publish: publish the rider's route (409 needsPrepare → call prepare first). */
export const onRequestPost: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, params, request }) => {
  const routeId = String(params.routeId);
  if (!(await ownedRoute(env, routeId, data.user.id))) return problem(404, "No such route of yours");
  if (!(await spend(env, data.user.id, "publish"))) return problem(429, overBudget("publish"));
  try {
    return json(await publishRoute(env, routeId, publicBase(request.url, env.PUBLIC_BASE_URL), `${data.user.tag} (#${data.user.id})`));
  } catch (e) {
    if (e instanceof NeedsPrepare) return json({ error: e.message, needsPrepare: e.remaining }, { status: 409 });
    return problem(500, (e as Error).message);
  }
};
