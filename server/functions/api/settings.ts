// GET   /api/settings → site-wide moderator settings (currently automodEnabled)
// PATCH /api/settings { automodEnabled: boolean } → toggle global auto-moderation
import { isAutomodEnabled, setAutomodEnabled } from "../../src/automod.ts";
import { json, problem, type Env } from "../../src/env.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const automodEnabled = await isAutomodEnabled(env);
  return json({ automodEnabled });
};

export const onRequestPatch: PagesFunction<Env, any, { user: string }> = async ({ env, data, request }) => {
  const b = (await request.json().catch(() => null)) as { automodEnabled?: unknown } | null;
  if (!b || typeof b.automodEnabled !== "boolean") {
    return problem(400, "automodEnabled (boolean) is required");
  }
  await setAutomodEnabled(env, b.automodEnabled, data.user);
  return json({ automodEnabled: b.automodEnabled });
};
