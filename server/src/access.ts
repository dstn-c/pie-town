// Verifies the Cloudflare Access login token (Cf-Access-Jwt-Assertion, RS256) on every admin
// API request, so the API stays closed even if the Access application were misconfigured.
// Docs: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/

interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }

let cachedKeys: { team: string; at: number; keys: Map<string, CryptoKey> } | null = null;
const KEY_TTL_MS = 60 * 60 * 1000;

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): any {
  return JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
}

async function keysFor(team: string, fetchImpl: typeof fetch): Promise<Map<string, CryptoKey>> {
  if (cachedKeys && cachedKeys.team === team && Date.now() - cachedKeys.at < KEY_TTL_MS) return cachedKeys.keys;
  const res = await fetchImpl(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: HTTP ${res.status}`);
  const body = (await res.json()) as { keys: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const k of body.keys) {
    keys.set(k.kid, await crypto.subtle.importKey("jwk", k as JsonWebKey, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  cachedKeys = { team, at: Date.now(), keys };
  return keys;
}

export interface AccessUser { email: string }

/** Returns the signed-in user, or throws with a reason. */
export async function verifyAccess(
  token: string | null,
  team: string,
  aud: string,
  fetchImpl: typeof fetch = fetch,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<AccessUser> {
  if (!token) throw new Error("not signed in");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const header = b64urlJson(parts[0]);
  const payload = b64urlJson(parts[1]);
  if (header.alg !== "RS256") throw new Error("unexpected token algorithm");
  const key = (await keysFor(team, fetchImpl)).get(header.kid);
  if (!key) throw new Error("unknown signing key");
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) throw new Error("bad signature");
  const auds: string[] = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) throw new Error("token is for another application");
  if (payload.iss !== `https://${team}`) throw new Error("token from another team");
  if (typeof payload.exp !== "number" || payload.exp < nowSec) throw new Error("token expired");
  if (typeof payload.email !== "string") throw new Error("token has no email");
  return { email: payload.email };
}

/** For tests: forget cached keys. */
export function _resetAccessKeys(): void {
  cachedKeys = null;
}
