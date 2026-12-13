// GET /leaderboard → public anonymous contributor leaderboard (applied fixes only).
import { json, type Env } from "../src/env.ts";
import { leaderboard } from "../src/gamification.ts";

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const data = await leaderboard(env, 15);
  return json(data, { headers: { "cache-control": "public, max-age=120" } });
};
