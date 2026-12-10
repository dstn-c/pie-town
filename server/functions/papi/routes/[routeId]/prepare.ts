import { overBudget, spend } from "../../../../src/budget.ts";
import { json, problem, type Env } from "../../../../src/env.ts";
import { prepareRoute } from "../../../../src/fragments.ts";
import { ownedRoute } from "../../../../src/owned.ts";
import type { SessionUser } from "../../../../src/session.ts";

/** POST /papi/routes/:routeId/prepare: like the admin one, for the route's owner. */
export const onRequestPost: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, params }) => {
  const routeId = String(params.routeId);
  if (!(await ownedRoute(env, routeId, data.user.id))) return problem(404, "No such route of yours");
  if (!(await spend(env, data.user.id, "prepare"))) return problem(429, overBudget("prepare"));
  return json(await prepareRoute(env, routeId));
};
