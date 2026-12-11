export interface Env {
  DB: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Optional: base URL written into route files' updateUrl (default: this site's address). */
  PUBLIC_BASE_URL?: string;
  /** Local development only (`.dev.vars`): skip Access on localhost. Ignored anywhere else. */
  DEV_NO_AUTH?: string;
  /** Strava API app (strava.com/settings/api). The id is public; the secret is a Pages secret. */
  STRAVA_CLIENT_ID?: string;
  STRAVA_CLIENT_SECRET?: string;
  /** Local development only: a stand-in Strava (test/mock-strava). Ignored unless on localhost. */
  STRAVA_BASE_URL?: string;
  /** Shared with the scheduled Worker in cron/ (a Pages secret): lets it call /internal/autopublish. */
  CRON_SECRET?: string;
  /** Static files (the stop map tiles), for checking riders' stops on the server. */
  ASSETS: Fetcher;
  /** R2 bucket holding stop-map tiles under the `v2/` key prefix (optional for local dev fallback). */
  TILES?: R2Bucket;
}

export function isLocal(url: string | URL): boolean {
  const h = new URL(url).hostname;
  return h === "localhost" || h === "127.0.0.1";
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(init.headers ?? {}) },
  });
}

export function problem(status: number, message: string): Response {
  return json({ error: message }, { status });
}
