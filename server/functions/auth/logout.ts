// POST /auth/logout: end this browser's session.
import { json, problem, type Env } from "../../src/env.ts";
import { endSession } from "../../src/session.ts";

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  if (request.headers.get("origin") !== new URL(request.url).origin) return problem(403, "Cross-site request refused");
  return json({ ok: true }, { headers: { "set-cookie": await endSession(env, request) } });
};
