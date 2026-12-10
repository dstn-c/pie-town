// Every /api request must carry a valid Cloudflare Access login (src/access.ts).
// Not configured = closed. DEV_NO_AUTH works only for requests to localhost.
import { verifyAccess } from "../../src/access.ts";
import { problem, type Env } from "../../src/env.ts";

export const onRequest: PagesFunction<Env, any, { user: string }> = async (ctx) => {
  const url = new URL(ctx.request.url);
  // Cloudflare Access signs in with a cookie, so a page on another site could make the
  // moderator's browser send writes here. Writes must come from this site's own pages.
  if (!["GET", "HEAD"].includes(ctx.request.method) && ctx.request.headers.get("origin") !== url.origin) {
    return problem(403, "Cross-site request refused");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (local && ctx.env.DEV_NO_AUTH === "1") {
    ctx.data.user = "dev@localhost";
    return ctx.next();
  }
  const team = ctx.env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = ctx.env.ACCESS_AUD?.trim();
  if (!team || !aud) return problem(503, "Admin API is locked: Cloudflare Access isn't configured (ACCESS_TEAM_DOMAIN / ACCESS_AUD).");
  try {
    const user = await verifyAccess(ctx.request.headers.get("cf-access-jwt-assertion"), team, aud);
    ctx.data.user = user.email;
  } catch (e) {
    return problem(401, `Not signed in: ${(e as Error).message}`);
  }
  return ctx.next();
};
