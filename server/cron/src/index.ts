// Calls the site's /internal/autopublish one step at a time (each step is one request, so each
// gets its own CPU budget) until there's nothing left or we near the 50-subrequest limit.
interface Env { SITE_URL: string; CRON_SECRET: string }

const MAX_STEPS = 45;

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(run(env));
  },
};

async function run(env: Env): Promise<void> {
  if (!env.CRON_SECRET) { console.log("CRON_SECRET not set"); return; }
  for (let i = 0; i < MAX_STEPS; i++) {
    const res = await fetch(`${env.SITE_URL.replace(/\/$/, "")}/internal/autopublish`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.CRON_SECRET}` },
    });
    const body = (await res.json().catch(() => ({}))) as { action?: string; more?: boolean; routeId?: string; version?: number; error?: string };
    if (!res.ok) { console.log(`autopublish: HTTP ${res.status} ${body.error ?? ""}`); return; }
    if (body.action !== "idle") console.log(`autopublish: ${body.action} ${body.routeId}${body.version ? ` v${body.version}` : ""}`);
    if (!body.more) return;
  }
  console.log("autopublish: step limit reached; continuing next hour");
}
