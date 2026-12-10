import { json, problem, type Env } from "../../../../src/env.ts";
import { NeedsPrepare, publicBase, publishRoute } from "../../../../src/publish.ts";

/** POST /api/routes/:routeId/publish: rebuild the route file from the stops as a new version. */
export const onRequestPost: PagesFunction<Env, any, { user: string }> = async ({ env, params, request, data }) => {
  try {
    const origin = publicBase(request.url, env.PUBLIC_BASE_URL);
    return json(await publishRoute(env, String(params.routeId), origin, data.user));
  } catch (e) {
    if (e instanceof NeedsPrepare) return json({ error: e.message, needsPrepare: e.remaining }, { status: 409 });
    const msg = (e as Error).message;
    return problem(/no route/.test(msg) ? 404 : /UNIQUE|constraint/i.test(msg) ? 409 : 500, msg);
  }
};
