// POST /papi/stops/suggest?id=<stop id> { hours?, notes?, closed?, source?, comment? }
// → { result: "applied" | "pending" } (src/suggest.ts says when a suggestion applies).
import { json, problem, type Env } from "../../../src/env.ts";
import type { StopRow } from "../../../src/publish.ts";
import type { SessionUser } from "../../../src/session.ts";
import { suggest } from "../../../src/suggest.ts";

export const onRequestPost: PagesFunction<Env, any, { user: SessionUser }> = async ({ env, data, request }) => {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return problem(400, "id is required");
  const stop = await env.DB.prepare("SELECT * FROM stops WHERE id = ?").bind(id).first<StopRow>();
  if (!stop) return problem(404, `No stop ${id}`);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return problem(400, "Body must be JSON");
  }
  const r = await suggest(env, data.user, stop, body);
  const { status, ...rest } = r;
  return json(rest, { status });
};
