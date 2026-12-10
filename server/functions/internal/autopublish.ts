// POST /internal/autopublish (Authorization: Bearer <CRON_SECRET>) → one step of auto-publish.
// Called by the scheduled Worker in cron/; not for people. See src/autopublish.ts.
import { autopublishStep, secretMatches } from "../../src/autopublish.ts";
import { json, problem, type Env } from "../../src/env.ts";
import { publicBase } from "../../src/publish.ts";

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  if (!env.CRON_SECRET) return problem(503, "Auto-publish isn't set up (CRON_SECRET).");
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secretMatches(given, env.CRON_SECRET)) return problem(401, "Bad secret");
  try {
    return json(await autopublishStep(env, publicBase(request.url, env.PUBLIC_BASE_URL)));
  } catch (e) {
    return problem(500, (e as Error).message);
  }
};
