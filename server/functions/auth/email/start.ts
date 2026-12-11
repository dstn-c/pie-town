// POST /auth/email/start: send a one-time 15-minute sign-in link (PLAN §5c step 5).
// Never stores the raw email address in D1.
import { isLocal, json, problem } from "../../../src/env.ts";
import {
  createMagicToken,
  emailConfigured,
  emailKey,
  normalizeEmail,
  sendMagicLink,
  type EmailAuthEnv,
} from "../../../src/email-auth.ts";

export async function handleEmailStart(
  env: EmailAuthEnv,
  request: Request,
  opts: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<Response> {
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) {
    return problem(403, "Cross-site request refused");
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, "Invalid JSON body");
  }

  const email = normalizeEmail((body as { email?: unknown } | null)?.email);
  if (!email) {
    return problem(400, "Please enter a valid email address.");
  }

  const localDev = isLocal(request.url) && env.DEV_NO_AUTH === "1" && !env.RESEND_API_KEY?.trim();
  if (!localDev && !emailConfigured(env)) {
    return problem(503, "Email sign-in isn't set up on this server yet.");
  }

  const hash = await emailKey(env, email, { allowDevFallback: localDev });
  const issued = await createMagicToken(env, hash, opts.now);
  if (!issued.ok) {
    return problem(429, "Too many sign-in links requested for that email. Try again in an hour.");
  }

  const magicUrl = `${url.origin}/auth/email/callback?token=${encodeURIComponent(issued.token)}`;

  if (localDev) {
    return json({
      ok: true,
      devLink: magicUrl,
      message: "Local dev: open the sign-in link below.",
    });
  }

  try {
    await sendMagicLink(env, email, magicUrl, opts.fetchImpl);
  } catch {
    await env.DB.prepare("DELETE FROM email_tokens WHERE token_hash = ?").bind(issued.tokenHash).run().catch(() => {});
    return problem(502, "Couldn't send the sign-in email right now. Please try again.");
  }

  return json({
    ok: true,
    message: "Check your email for a sign-in link (good for 15 minutes).",
  });
}

export const onRequestPost: PagesFunction<EmailAuthEnv> = ({ env, request }) => handleEmailStart(env, request);
