import { json, problem, type Env } from "../../../../src/env.ts";
import { prepareRoute } from "../../../../src/fragments.ts";

/** POST /api/routes/:routeId/prepare: build a small batch of missing stop fragments. Call until remaining = 0. */
export const onRequestPost: PagesFunction<Env> = async ({ env, params }) => {
  try {
    return json(await prepareRoute(env, String(params.routeId)));
  } catch (e) {
    const msg = (e as Error).message;
    return problem(/no route/.test(msg) ? 404 : 500, msg);
  }
};
