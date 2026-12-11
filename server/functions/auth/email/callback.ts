// GET /auth/email/callback?token=...: verify a one-time email sign-in link and start a session.
import { consumeMagicLink, type EmailAuthEnv } from "../../../src/email-auth.ts";
import { startSession } from "../../../src/session.ts";

const back = (msg: string | null, headers: Headers = new Headers()) => {
  headers.set("location", msg ? `/my/?error=${encodeURIComponent(msg)}` : "/my/");
  headers.set("cache-control", "no-store");
  return new Response(null, { status: 302, headers });
};

export async function handleEmailCallback(
  env: EmailAuthEnv,
  request: Request,
  opts: { now?: Date } = {},
): Promise<Response> {
  const token = new URL(request.url).searchParams.get("token")?.trim();
  if (!token) {
    return back("That sign-in link is missing its token. Ask for a new one.");
  }

  try {
    const res = await consumeMagicLink(env, token, opts.now);
    if (!res.ok) return back(res.message);
    const headers = new Headers();
    headers.append("set-cookie", await startSession(env, res.user.id));
    return back(null, headers);
  } catch (e) {
    return back((e as Error).message || "Sign-in failed; please try again.");
  }
}

export const onRequestGet: PagesFunction<EmailAuthEnv> = ({ env, request }) => handleEmailCallback(env, request);
