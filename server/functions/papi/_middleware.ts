// /papi: the public rider API (PLAN §5b phase 3). Needs a signed-in rider; anything that
// changes data must come from this site's own pages (Origin check, plus SameSite cookies).
import { problem, type Env } from "../../src/env.ts";
import { sessionUser, type SessionUser } from "../../src/session.ts";

export const onRequest: PagesFunction<Env, any, { user: SessionUser }> = async (ctx) => {
  const { request } = ctx;
  if (request.method !== "GET" && request.headers.get("origin") !== new URL(request.url).origin) {
    return problem(403, "Cross-site request refused");
  }
  const user = await sessionUser(ctx.env, request);
  if (!user) return problem(401, "Not signed in");
  ctx.data.user = user;
  return ctx.next();
};
