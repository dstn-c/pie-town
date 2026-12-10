// Stand-in for Strava's OAuth + API, for local testing only (server/README.md → Local
// development). Set STRAVA_BASE_URL=http://localhost:8790 in .dev.vars.
//   node test/mock-strava/server.mjs <route.gpx> [<route2.gpx> ...]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const gpxFiles = process.argv.slice(2);
const routes = gpxFiles.map((f, i) => ({ id_str: String(3448381750535933498n + BigInt(i)), name: basename(f).replace(/\.(gpx|xml)+$/i, "").replace(/[_-]/g, " "), file: f }));
const athletes = [{ id: 1234567, firstname: "Dustin", lastname: "Tester" }, { id: 7654321, firstname: "Sam", lastname: "Rider" }];
let athlete = athletes[0];
let logins = 0;
let n = 0;
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/oauth/authorize") {
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("state", url.searchParams.get("state"));
    back.searchParams.set("code", "code-" + ++n);
    back.searchParams.set("scope", url.searchParams.get("scope"));
    res.writeHead(302, { location: back.toString() }); return res.end();
  }
  if (url.pathname === "/oauth/token" && req.method === "POST") {
    let body = ""; for await (const c of req) body += c;
    const p = new URLSearchParams(body);
    if (p.get("client_secret") !== "dev-secret") return json(res, 401, { message: "bad secret" });
    const short = process.env.SHORT_TOKENS ? 60 : 21600;
    // ROTATE_ATHLETES=1: each new sign-in alternates between two athletes (two-rider tests).
    if (p.get("grant_type") === "authorization_code" && process.env.ROTATE_ATHLETES) athlete = athletes[logins++ % 2];
    return json(res, 200, { access_token: "acc-" + ++n, refresh_token: "ref-" + n, expires_at: Math.floor(Date.now() / 1000) + short, athlete });
  }
  if (url.pathname === "/oauth/deauthorize") return json(res, 200, { ok: true });
  if (!/^Bearer acc-\d+$/.test(req.headers.authorization ?? "")) return json(res, 401, { message: "Authorization Error" });
  if (url.pathname === `/api/v3/athletes/${athlete.id}/routes`) {
    return json(res, 200, routes.map((r) => ({ id: Number(r.id_str), id_str: r.id_str, name: r.name, distance: 275000, elevation_gain: 4980, private: true, type: 1, updated_at: "2026-12-01T00:00:00Z" })));
  }
  const m = /^\/api\/v3\/routes\/(\d+)\/export_gpx$/.exec(url.pathname);
  const r = m && routes.find((x) => x.id_str === m[1]);
  if (r) { res.writeHead(200, { "content-type": "application/gpx+xml" }); return res.end(readFileSync(r.file)); }
  json(res, 404, { message: "Record Not Found" });
}).listen(8790, () => console.log(`mock Strava on :8790 with ${routes.length} routes`));
