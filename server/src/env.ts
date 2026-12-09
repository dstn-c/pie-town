export interface Env {
  DB: D1Database;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Optional: base URL written into route files' updateUrl (default: this site's address). */
  PUBLIC_BASE_URL?: string;
  /** Local development only (`.dev.vars`): skip Access on localhost. Ignored anywhere else. */
  DEV_NO_AUTH?: string;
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
