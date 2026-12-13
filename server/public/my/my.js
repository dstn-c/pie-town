// "Fix a stop" (/my/, PLAN §5c step 5): riders sign in with email or Strava, find stops along a
// shared route or a local GPX file (matched in the browser, never uploaded), and send hours,
// notes or closure fixes that help every device. Publishing a shared route is optional below.
import { cellOf, matchGpx } from "../js/match.js";

const $ = (id) => document.getElementById(id);
const TILES = "/tiles/v2";
const PENDING_STOP_KEY = "pietown.pendingStop";
const PASS_SUFFIX = /#p\d+$/;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
let found = null;
let gpxText = null;
let stravaPage = 1;
let stravaLoaded = false;
let currentProvider = null;
let currentTag = null;
let currentStats = null;
let tileIndexPromise = null;

function parseCoord(raw, min, max) {
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function readPendingStopFromUrl(q) {
  const id = q.get("stop")?.trim();
  if (!id) return null;
  return { id, lat: parseCoord(q.get("lat"), -90, 90), lon: parseCoord(q.get("lon"), -180, 180) };
}

function savePendingStop(target) {
  try { sessionStorage.setItem(PENDING_STOP_KEY, JSON.stringify(target)); } catch {}
}

function loadPendingStop() {
  try {
    const raw = sessionStorage.getItem(PENDING_STOP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.id === "string" && parsed.id ? parsed : null;
  } catch {
    return null;
  }
}

function clearPendingStop() {
  try { sessionStorage.removeItem(PENDING_STOP_KEY); } catch {}
}

function getTileIndex() {
  if (!tileIndexPromise) {
    tileIndexPromise = fetch(`${TILES}/index.json`).then((r) => {
      if (!r.ok) throw new Error("The stop map isn't available right now.");
      return r.json();
    }).catch((err) => {
      tileIndexPromise = null;
      throw err;
    });
  }
  return tileIndexPromise;
}

function banner(msg, ok = false) {
  $("banner").textContent = msg;
  $("banner").className = "pt-banner " + (ok ? "pt-banner-ok" : "pt-banner-error");
  $("banner").hidden = !msg;
}
function askToReconnect(message) {
  const b = $("banner");
  b.className = "pt-banner pt-banner-warn";
  b.hidden = false;
  b.replaceChildren(document.createTextNode(message + " "));
  const link = document.createElement("a");
  if (currentProvider === "strava") {
    link.href = "/auth/strava/start";
    link.textContent = "Reconnect with Strava";
  } else {
    link.href = "/my/";
    link.textContent = "Sign in again";
  }
  b.append(link);
}
const say = (msg, cls = "") => { $("result").textContent = msg; $("result").className = "preview " + cls; };
const sayFixGpx = (msg, cls = "dim") => { $("fixGpxStatus").textContent = msg; $("fixGpxStatus").className = "preview " + cls; };

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  // Signed out, or the Strava connection needs renewing: say so and offer to reconnect.
  // Never reload here: a page that reloads on every 401 loops forever.
  if (res.status === 401 && path !== "/papi/me") {
    const body = await res.json().catch(() => ({}));
    askToReconnect(body.error || "Your sign-in has expired.");
    throw Object.assign(new Error(body.error || "Signed out"), { status: 401, body, handled: true });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status, body });
  return body;
}
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body ?? {}) });

async function start() {
  const q = new URLSearchParams(location.search);
  if (q.get("error")) banner(q.get("error"));
  if (q.get("msg")) banner(q.get("msg"), true);
  let pendingStop = readPendingStopFromUrl(q);
  if (pendingStop) savePendingStop(pendingStop);
  else pendingStop = loadPendingStop();
  if (q.size) history.replaceState(null, "", "/my/");
  let me;
  try {
    me = await api("/papi/me");
  } catch (e) {
    if (e.status !== 401) banner("Couldn't load: " + e.message);
    else if (pendingStop && !q.get("error")) banner("Sign in to fix that stop — it will open right after.", true);
    $("signedOut").hidden = false;
    loadLeaderboard();
    return;
  }
  currentProvider = me.user.provider;
  currentTag = me.user.tag;
  currentStats = me.stats || null;
  $("who").textContent = currentProvider === "email"
    ? `Signed in by email · you appear as ${me.user.tag}`
    : `Signed in with Strava · you appear as ${me.user.tag}`;
  if (currentProvider !== "strava") {
    $("tabStrava").hidden = true;
    $("paneStrava").hidden = true;
    $("tabStrava").classList.remove("on");
    $("tabGpx").classList.add("on");
    $("paneGpx").hidden = false;
  }
  $("signedIn").hidden = false;
  renderImpact(currentStats);
  loadLeaderboard();
  showMine(me.routes);
  const routesPromise = loadFixRoutes(me.routes, { keepForm: !!pendingStop });
  if (pendingStop) openDeepLinkedStop(pendingStop, routesPromise);
}

$("emailForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const email = $("emailInput").value.trim();
  const msg = $("emailMsg");
  const btn = $("emailSend");
  if (!email) return;
  btn.disabled = true;
  msg.className = "preview dim";
  msg.textContent = "Sending sign-in link…";
  msg.hidden = false;
  try {
    const r = await post("/auth/email/start", { email });
    msg.className = "preview ok";
    msg.replaceChildren(document.createTextNode(r.message || "Check your email for a sign-in link (good for 15 minutes)."));
    if (typeof r.devLink === "string" && (r.devLink.startsWith("/") || r.devLink.startsWith(location.origin + "/"))) {
      const link = document.createElement("a");
      link.href = r.devLink;
      link.textContent = "Open local sign-in link";
      msg.append(document.createElement("br"), link);
    }
  } catch (e) {
    msg.className = "preview err";
    msg.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
});

function showMine(routes) {
  $("mineCount").textContent = routes.length ? `${routes.length} ${routes.length === 1 ? "route" : "routes"}` : "";
  $("mine").innerHTML = routes.length ? routes.map((r) => {
    const state = r.published_at ? `v${r.current_version} on the Karoo list${r.changed_since ? " · new changes go out within about an hour" : ""}` : "not published yet";
    return `<li data-id="${esc(r.id)}"><div><div class="t">${esc(r.name)}</div>
      <div class="s">${r.stops} stops${r.length_mi ? ` · ${r.length_mi} mi` : ""} · ${state}${r.race_start ? ` · hours from ${esc(r.race_start)}` : ""} · Route ID: <code>${esc(r.id)}</code></div></div>
      <div>${r.published_at ? `<button class="pt-btn pt-btn-quiet" data-act="copy-id">Copy ID</button> ` : ""}${r.changed_since || !r.published_at ? `<button class="pt-btn pt-btn-primary" data-act="publish">Publish</button> ` : ""}<button class="pt-btn pt-btn-danger" data-act="delete">Delete</button></div></li>`;
  }).join("") : `<li class="dim">None yet. You don't need to add a route here unless you want it in the shared catalog.</li>`;
}

async function refreshMine() {
  const { routes, stats } = await api("/papi/me");
  if (stats) { currentStats = stats; renderImpact(stats); }
  showMine(routes);
  loadFixRoutes(routes);
}

function renderImpact(stats) {
  const card = $("impactCard");
  if (!stats) { card.hidden = true; return; }
  const tierEl = $("impTier");
  tierEl.textContent = stats.tier;
  tierEl.className = `tier-pill tier-${stats.tierId || "newcomer"}`;
  $("impTrusted").hidden = !stats.trusted;
  $("impRank").textContent = stats.rank ? `#${stats.rank} on the board` : "";
  $("impStops").textContent = `${stats.stopsFixed} ${stats.stopsFixed === 1 ? "stop" : "stops"} fixed`;
  $("impPending").hidden = !stats.pendingFixes;
  $("impPending").textContent = stats.pendingFixes ? `${stats.pendingFixes} waiting review` : "";
  const bar = $("impBar");
  if (stats.nextTier && stats.nextTierMin) {
    bar.max = stats.nextTierMin;
    bar.value = Math.min(stats.stopsFixed, stats.nextTierMin);
    $("impNext").textContent = stats.stopsFixed === 0
      ? "Fix your first stop below to earn Scout and appear on the board."
      : `${stats.remainingToNext} more verified ${stats.remainingToNext === 1 ? "stop" : "stops"} to reach ${stats.nextTier} (${stats.nextTierMin})`;
  } else {
    bar.max = 1;
    bar.value = 1;
    $("impNext").textContent = "Top tier reached — thank you for keeping riders fed and watered!";
  }
  card.hidden = false;
}

async function loadLeaderboard() {
  try {
    const data = await fetch("/leaderboard").then((r) => (r.ok ? r.json() : null));
    if (!data || !Array.isArray(data.leaders)) return;
    const { leaders, totals } = data;
    $("boardTotals").textContent = totals.stopsFixed
      ? `${totals.stopsFixed.toLocaleString()} ${totals.stopsFixed === 1 ? "stop" : "stops"} fixed by ${totals.contributors.toLocaleString()} ${totals.contributors === 1 ? "rider" : "riders"}`
      : "Be the first on the board";
    if (!leaders.length) {
      $("boardList").innerHTML = `<li class="dim"><span class="board-rank">—</span><span>No verified rider fixes yet. Fix a stop above to claim #1!</span><span class="board-score"></span></li>`;
    } else {
      const hasMe = currentTag && leaders.some((l) => l.tag === currentTag);
      const rowHtml = (l, isSep = false) => {
        const isMe = currentTag && l.tag === currentTag;
        return `<li class="${isMe ? "me" : ""}${isSep ? " sep" : ""}">` +
          `<span class="board-rank">#${l.rank}</span>` +
          `<span class="board-who"><span class="board-tag">${esc(l.tag)}</span>${isMe ? `<span class="board-you">you</span>` : ""}<span class="board-tier">${esc(l.tier)}</span></span>` +
          `<span class="board-score">${l.stopsFixed} ${l.stopsFixed === 1 ? "stop" : "stops"}</span></li>`;
      };
      let html = leaders.map((l) => rowHtml(l)).join("");
      if (!hasMe && currentTag && currentStats && currentStats.rank && currentStats.stopsFixed > 0) {
        html += rowHtml({ rank: currentStats.rank, tag: currentTag, stopsFixed: currentStats.stopsFixed, tier: currentStats.tier }, true);
      }
      $("boardList").innerHTML = html;
    }
    $("boardCard").hidden = false;
  } catch {
    // Non-critical widget; skip silently if unavailable.
  }
}

function renderCoverage(stops) {
  const box = $("fixCoverage");
  const expected = stops.filter((s) => s.category !== "water" && !s.closed);
  if (!expected.length) { box.hidden = true; return; }
  const withHours = expected.filter((s) => Boolean(s.hours)).length;
  const missing = expected.length - withHours;
  const callable = expected.filter((s) => !s.hours && Boolean(s.phone)).length;
  const pct = Math.round((withHours / expected.length) * 100);
  const label = fix.mode === "gpx" ? (fix.gpxName || "This GPX") : (fix.route?.name || "This route");
  $("fixCovLabel").textContent = `${label}: ${withHours.toLocaleString()} of ${expected.length.toLocaleString()} stops have hours`;
  $("fixCovPct").textContent = `${pct}%`;
  $("fixCovBar").max = expected.length;
  $("fixCovBar").value = withHours;
  $("fixCovSub").textContent = missing === 0
    ? "100% of food, lodging & bike stops have hours!"
    : `${missing.toLocaleString()} food, lodging & bike ${missing === 1 ? "stop still needs" : "stops still need"} hours${callable ? ` (${callable.toLocaleString()} with a phone number to call)` : ""}.`;
  box.hidden = false;
}

$("routesDrawer").addEventListener("toggle", () => {
  if ($("routesDrawer").open && currentProvider === "strava" && !stravaLoaded) {
    stravaLoaded = true;
    loadStrava();
  }
});

$("mine").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const id = b.closest("li").dataset.id;
  const name = b.closest("li").querySelector(".t").textContent;
  try {
    if (b.dataset.act === "copy-id") {
      try {
        await navigator.clipboard.writeText(id);
        b.textContent = "Copied";
        setTimeout(() => { b.textContent = "Copy ID"; }, 1800);
      } catch {
        prompt("Copy Route ID:", id);
      }
      return;
    } else if (b.dataset.act === "delete") {
      if (!confirm(`Delete "${name}"? It leaves the Karoo route list (Karoos that downloaded it keep their copy).`)) return;
      await api(`/papi/routes/${encodeURIComponent(id)}`, { method: "DELETE" });
      banner(`Deleted ${name}.`, true);
    } else {
      b.disabled = true;
      const r = await publish(id, (m) => { b.textContent = m; });
      banner(`Published ${name} v${r.version} to the route catalog.`, true);
    }
    await refreshMine();
  } catch (x) { banner(x.message); b.disabled = false; }
});

async function publish(id, progress) {
  for (;;) {
    try {
      return await post(`/papi/routes/${encodeURIComponent(id)}/publish`);
    } catch (e) {
      if (e.status !== 409 || !e.body?.needsPrepare) throw e;
      const total = e.body.needsPrepare;
      for (let left = total; left > 0;) {
        progress(`Preparing ${total - left}/${total}…`);
        left = (await post(`/papi/routes/${encodeURIComponent(id)}/prepare`)).remaining;
      }
      progress("Publishing…");
    }
  }
}

// --- Strava routes (optional catalog drawer) -----------------------------------

async function loadStrava(more = false) {
  if (!more) { stravaPage = 1; $("stravaList").innerHTML = `<li class="dim">Loading your Strava routes…</li>`; }
  try {
    const r = await api(`/papi/strava/routes?page=${stravaPage}`);
    const items = r.routes.map((x) => `<li data-id="${esc(x.id)}" data-name="${esc(x.name)}"><div><div class="t">${esc(x.name)}</div>
      <div class="s">${x.miles} mi · ${x.climbFt.toLocaleString()} ft${x.private ? " · private" : ""}${x.type === "run" ? " · run" : ""}</div></div>
      <a class="strava-link" href="https://www.strava.com/routes/${esc(x.id)}" target="_blank" rel="noopener">View on Strava</a></li>`).join("");
    if (!more) $("stravaList").innerHTML = items || `<li class="dim">No saved routes on Strava. Make one there (or upload a GPX).</li>`;
    else $("stravaList").insertAdjacentHTML("beforeend", items);
    $("more").hidden = !r.more;
  } catch (e) {
    $("stravaList").innerHTML = `<li class="dim">${esc(e.message)}</li>`;
  }
}
$("more").addEventListener("click", () => { stravaPage++; loadStrava(true); });

$("stravaList").addEventListener("click", async (e) => {
  if (e.target.closest("a")) return; // "View on Strava" opens Strava, doesn't pick the route
  const li = e.target.closest("li[data-id]");
  if (!li) return;
  for (const x of $("stravaList").children) x.classList.toggle("sel", x === li);
  gpxText = null;
  openForm(li.dataset.name, "Strava route");
  say("Getting the route from Strava…");
  try {
    const res = await fetch(`/papi/strava/gpx?id=${encodeURIComponent(li.dataset.id)}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    gpxText = await res.text();
    find();
  } catch (x) { say("Couldn't get it from Strava: " + x.message, "err"); }
});

// --- GPX upload (optional catalog drawer) --------------------------------------

$("gpxFile").addEventListener("change", async () => {
  const f = $("gpxFile").files[0];
  if (!f) return;
  if (f.size > 30e6) { banner("That file is over 30 MB; is it really a GPX?"); return; }
  gpxText = await f.text();
  const name = (/<name>\s*(?:<!\[CDATA\[)?([^<\]]+)/.exec(gpxText) || [])[1]?.trim() || f.name.replace(/\.(gpx|xml)+$/i, "");
  openForm(name, f.name);
  find();
});

for (const [tab, pane] of [["tabStrava", "paneStrava"], ["tabGpx", "paneGpx"]]) {
  $(tab).addEventListener("click", () => {
    if (pane === "paneStrava" && currentProvider !== "strava") return;
    for (const t of ["tabStrava", "tabGpx"]) $(t).classList.toggle("on", t === tab);
    $("paneStrava").hidden = pane !== "paneStrava";
    $("paneGpx").hidden = pane !== "paneGpx";
    if (pane === "paneStrava" && !stravaLoaded) { stravaLoaded = true; loadStrava(); }
  });
}

// --- find + save (optional catalog drawer) -------------------------------------

function openForm(name, source) {
  found = null;
  $("addForm").hidden = false;
  $("name").value = name;
  $("picked").textContent = source;
  $("save").disabled = true;
  $("msg").textContent = "";
}

async function find() {
  say("Loading the stop map…");
  try {
    const index = await getTileIndex();
    found = await matchGpx(gpxText, {
      routeId: "new",
      index,
      fetchTile: (c) => fetch(`${TILES}/${c}.json`).then((r) => { if (!r.ok) throw new Error(`map area ${c}: HTTP ${r.status}`); return r.json(); }),
      onProgress: (d, n) => say(`Finding stops: map area ${d} of ${n}…`),
    });
    const by = found.report.byCategory;
    $("picked").textContent = `${found.lengthMi.toFixed(1)} mi · ${Math.round(found.gainM * 3.28084).toLocaleString()} ft climbing`;
    const lines = [`${found.pois.length} stops: food ${by.food}, water ${by.water}, lodging ${by.lodging}, bike ${by.bike}.`];
    if (found.uncovered.length) lines.push(`Part of this route is outside the stop map, so stops there are missing. Pie Town covers ${index.sources.filter((s) => s.includes("/")).map((s) => s.split("/").pop().replace(/-/g, " ")).join(", ")} for now.`);
    if (!found.pois.length) lines.push("No stops found along this route.");
    say(lines.join("\n"), found.uncovered.length || !found.pois.length ? "err" : "ok");
    $("save").disabled = !found.pois.length;
  } catch (e) {
    found = null;
    say("Couldn't read the route: " + e.message, "err");
  }
}

/** Stops grouped by map area: the server checks each group against that area's tile. */
function groups(pois) {
  const by = new Map();
  for (const p of pois) {
    const c = cellOf(p.lat, p.lon);
    if (!by.has(c)) by.set(c, []);
    by.get(c).push({ id: p.id, routeMile: p.routeMile, detourM: p.detourM });
  }
  const out = [];
  for (const [cell, list] of by) for (let i = 0; i < list.length; i += 300) out.push({ cell, entries: list.slice(i, i + 300) });
  return out;
}

$("addForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!found) return;
  $("save").disabled = true;
  banner("");
  const name = $("name").value.trim();
  let id = null;
  try {
    ({ id } = await post("/papi/routes", { name, raceStart: $("start").value || null, raceDays: Number($("days").value) || 14, track: found.track, lengthMi: found.lengthMi }));
    const parts = groups(found.pois);
    for (let i = 0; i < parts.length; i++) {
      $("msg").textContent = `Saving stops ${i + 1}/${parts.length}…`;
      await post(`/papi/routes/${encodeURIComponent(id)}/import`, parts[i]);
    }
    const r = await publish(id, (m) => { $("msg").textContent = m; });
    banner(`${name} is ready (${r.pois} stops) in the route catalog. Updates reach devices automatically.`, true);
    $("addForm").hidden = true;
    $("msg").textContent = "";
    $("gpxFile").value = "";
    for (const x of $("stravaList").children) x.classList.remove("sel");
    found = null;
    await refreshMine();
  } catch (e) {
    $("msg").textContent = "Not saved: " + e.message;
    if (id) await api(`/papi/routes/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    $("save").disabled = false;
  }
});

// --- browser-side GPX waypoint export (zero server upload) ---------------------

const GPX_MAX_WAYPOINTS = 180;
const GPX_MAX_NAME_LEN = 28;
const GPX_MAX_HOURS_LEN = 14;
const GPX_ILLEGAL_XML_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g;
const GPX_WATER_HINT_RE = /\b(water|spring|tap|fountain|spigot|well)\b/i;
const GPX_BIKE_HINT_RE = /\b(bike|bicycle|cycle|cyclery|velo)\b/i;
const GPX_SYM = { food: "Food", water: "Water Source", lodging: "Lodging", bike: "Bike Shop" };
const GPX_DEFAULT_NAME = { food: "Food", water: "Water", lodging: "Lodging", bike: "Bike Shop" };

function xmlEsc(s) {
  return String(s ?? "")
    .replace(GPX_ILLEGAL_XML_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmt12h(hour, minute) {
  const h = ((hour % 24) + 24) % 24;
  const suffix = h < 12 ? "a" : "p";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return minute === 0 ? `${h12}${suffix}` : `${h12}:${String(minute).padStart(2, "0")}${suffix}`;
}

function compactSingleHoursRule(rule) {
  let s = rule.trim().replace(/\s+/g, " ");
  if (!s) return "";
  if (/^24\/7$/i.test(s)) return "24/7";
  if (/^(?:(?:Mo-Su|Su-Sa)(?:\s*,\s*PH)?|PH\s*,\s*(?:Mo-Su|Su-Sa))?\s*0?0:00\s*-\s*24:00$/i.test(s)) return "24/7";
  if (/^(?:off|closed)$/i.test(s)) return "closed";
  s = s.replace(/^(?:(?:Mo-Su|Su-Sa)(?:\s*,\s*PH)?|PH\s*,\s*(?:Mo-Su|Su-Sa))\s+/i, "");
  s = s.replace(/\b(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\b/g, (m, h1s, m1s, h2s, m2s) => {
    const h1 = Number(h1s), m1 = Number(m1s), h2 = Number(h2s), m2 = Number(m2s);
    if (h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59) return m;
    if (h1 === 0 && m1 === 0 && h2 === 24 && m2 === 0) return "24h";
    return `${fmt12h(h1, m1)}-${fmt12h(h2, m2)}`;
  });
  s = s.replace(/\b(\d{1,2}):(\d{2})\+/g, (m, hs, ms) => {
    const h = Number(hs), min = Number(ms);
    if (h > 24 || min > 59) return m;
    return `${fmt12h(h, min)}+`;
  });
  if (s === "24h") return "24/7";
  return s.replace(/\s*,\s*/g, ",").replace(/\s+/g, " ").trim();
}

function formatCompactHours(hours) {
  if (!hours || typeof hours !== "string") return "";
  const cleaned = hours.replace(GPX_ILLEGAL_XML_RE, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (/^24\/7$/i.test(cleaned)) return "24/7";
  const parts = cleaned.split(";").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return "";
  const primary = parts.length === 1 ? parts[0] : (parts.find((p) => !/\b(?:off|closed)\b/i.test(p)) ?? parts[0]);
  const compact = compactSingleHoursRule(primary);
  if (!compact) return "";
  return compact.length <= GPX_MAX_HOURS_LEN ? compact : "var hrs";
}

function formatWaypointName(name, category, hours) {
  const cleanName = String(name ?? "").replace(GPX_ILLEGAL_XML_RE, "").replace(/\s+/g, " ").trim() || GPX_DEFAULT_NAME[category] || "Stop";
  const compactHrs = formatCompactHours(hours);
  const needWaterTag = category === "water" && !GPX_WATER_HINT_RE.test(cleanName);
  const needBikeTag = category === "bike" && !GPX_BIKE_HINT_RE.test(cleanName);
  let suffix = "";
  if (compactHrs) {
    if (needWaterTag && ` (W ${compactHrs})`.length <= GPX_MAX_NAME_LEN - 8) suffix = ` (W ${compactHrs})`;
    else if (needBikeTag && ` (Bike ${compactHrs})`.length <= GPX_MAX_NAME_LEN - 8) suffix = ` (Bike ${compactHrs})`;
    else suffix = ` (${compactHrs})`;
  } else if (needWaterTag) {
    suffix = " (W)";
  } else if (needBikeTag) {
    suffix = " (Bike)";
  }
  if (!suffix) return cleanName.slice(0, GPX_MAX_NAME_LEN).trimEnd();
  const maxBase = GPX_MAX_NAME_LEN - suffix.length;
  if (cleanName.length <= maxBase) return `${cleanName}${suffix}`;
  const sliced = cleanName.slice(0, Math.max(1, maxBase));
  const trimmed = sliced.replace(/[\s\-–—,:;]+$/, "");
  return `${trimmed || sliced}${suffix}`;
}

function waypointPriority(p) {
  const hasHours = Boolean(typeof p.hours === "string" && p.hours.trim());
  const verified = Boolean(p.hours_verified_at && String(p.hours_verified_at).trim());
  if (p.category === "food" || p.category === "water") return hasHours ? (verified ? 0 : 1) : 2;
  if (p.category === "bike") return hasHours ? (verified ? 3 : 4) : 5;
  if (p.category === "lodging") return hasHours ? (verified ? 6 : 7) : 8;
  return 9;
}

function selectLocalWaypoints(stops, max = GPX_MAX_WAYPOINTS) {
  const limit = Math.max(1, Math.min(200, Math.floor(max)));
  const eligible = stops
    .filter((s) => s && !s.closed && Number.isFinite(s.lat) && Number.isFinite(s.lon) && s.category in GPX_SYM)
    .sort((a, b) => (a.route_mile ?? Infinity) - (b.route_mile ?? Infinity) || String(a.id ?? "").localeCompare(String(b.id ?? "")));
  const seen = new Set();
  const deduped = [];
  for (const s of eligible) {
    const key = String(s.id ?? `${s.category}:${s.lat},${s.lon}:${s.name}`).replace(PASS_SUFFIX, "");
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(s);
  }
  if (deduped.length <= limit) return deduped;
  return [...deduped]
    .sort((a, b) =>
      waypointPriority(a) - waypointPriority(b) ||
      (a.detour_m ?? Infinity) - (b.detour_m ?? Infinity) ||
      (a.route_mile ?? Infinity) - (b.route_mile ?? Infinity) ||
      String(a.id ?? "").localeCompare(String(b.id ?? "")))
    .slice(0, limit)
    .sort((a, b) => (a.route_mile ?? Infinity) - (b.route_mile ?? Infinity) || String(a.id ?? "").localeCompare(String(b.id ?? "")));
}

function formatLocalWaypointXml(s) {
  const wptName = formatWaypointName(s.name, s.category, s.hours);
  const parts = [];
  const rawName = String(s.name ?? "").replace(GPX_ILLEGAL_XML_RE, "").replace(/\s+/g, " ").trim();
  if (rawName && !wptName.startsWith(rawName)) parts.push(rawName);
  if (typeof s.route_mile === "number" && Number.isFinite(s.route_mile)) parts.push(`mi ${s.route_mile.toFixed(1)}`);
  if (typeof s.detour_m === "number" && Number.isFinite(s.detour_m)) {
    parts.push(s.detour_m > 0 ? `${Math.round(s.detour_m)}m detour` : "on route");
  }
  const hours = typeof s.hours === "string" && s.hours.trim() ? s.hours.trim() : null;
  const verifiedAt = typeof s.hours_verified_at === "string" && s.hours_verified_at.trim() ? s.hours_verified_at.trim() : null;
  if (hours) parts.push(`Hours: ${hours}${verifiedAt ? ` (verified ${verifiedAt})` : ""}`);
  else if (verifiedAt) parts.push(`Verified: ${verifiedAt}`);
  const phone = typeof s.phone === "string" && s.phone.trim() ? s.phone.trim() : null;
  if (phone) parts.push(`Tel: ${phone}`);
  const notes = typeof s.notes === "string" && s.notes.trim() ? s.notes.trim() : null;
  if (notes) parts.push(notes);
  const desc = parts.join(" · ");
  const lines = [
    `  <wpt lat="${s.lat.toFixed(6)}" lon="${s.lon.toFixed(6)}">`,
    `    <name>${xmlEsc(wptName)}</name>`,
  ];
  if (desc) lines.push(`    <desc>${xmlEsc(desc)}</desc>`);
  lines.push(
    `    <sym>${xmlEsc(GPX_SYM[s.category] || "Waypoint")}</sym>`,
    `    <type>${xmlEsc(s.category)}</type>`,
    `  </wpt>`,
  );
  return lines.join("\n");
}

function injectWaypointsIntoGpx(originalGpx, stops, max = GPX_MAX_WAYPOINTS) {
  const selected = selectLocalWaypoints(stops, max);
  if (!selected.length) return originalGpx;
  const tokenRe = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[a-zA-Z_][\w.-]*:)?(?:rte|trk)(?=[\s>/])|<\/(?:[a-zA-Z_][\w.-]*:)?gpx\s*>/gi;
  let idx = -1;
  let m;
  while ((m = tokenRe.exec(originalGpx)) !== null) {
    if (m[0].startsWith("<!--") || m[0].startsWith("<![CDATA[")) continue;
    idx = m.index;
    break;
  }
  if (idx < 0) throw new Error("GPX file is missing <trk>, <rte>, or </gpx>.");
  let insertAt = idx;
  let lineStart = idx;
  while (lineStart > 0 && (originalGpx[lineStart - 1] === " " || originalGpx[lineStart - 1] === "\t")) {
    lineStart--;
  }
  if (lineStart === 0 || originalGpx[lineStart - 1] === "\n" || originalGpx[lineStart - 1] === "\r") {
    insertAt = lineStart;
  }
  const wptXml = selected.map(formatLocalWaypointXml).join("\n");
  const before = originalGpx.slice(0, insertAt);
  const after = originalGpx.slice(insertAt);
  const prefix = before.length === 0 || before.endsWith("\n") ? "" : "\n";
  return `${before}${prefix}${wptXml}\n${after}`;
}

// --- fix a stop (primary workflow) ---------------------------------------------

const fix = {
  mode: "route", // "route" | "gpx"
  routes: [],
  stops: [],
  gpxStops: [],
  gpxName: null,
  localGpxText: null,
  pending: new Set(),
  stop: null,
  route: null,
};

function updateRouteGpxDownload() {
  const id = $("fixRoute").value;
  const r = fix.routes.find((x) => x.id === id);
  const ok = Boolean(r && r.published);
  const link = $("fixDownloadRouteGpx");
  if (ok) {
    link.href = `/gpx/${encodeURIComponent(r.id)}.gpx`;
    link.download = `${r.id}-pietown.gpx`;
  } else {
    link.href = "#";
    link.removeAttribute("download");
  }
  link.hidden = !ok;
  $("fixRouteActions").hidden = !ok;
}

function updateLocalGpxDownload() {
  const ok = Boolean(fix.localGpxText && fix.gpxStops.some((s) => !s.closed));
  $("fixDownloadLocalGpx").hidden = !ok;
  $("fixGpxActions").hidden = !ok;
}

function activeFixStops() {
  return fix.mode === "gpx" ? fix.gpxStops : fix.stops;
}

function activeFixQuery() {
  return (fix.mode === "gpx" ? $("fixGpxSearch").value : $("fixSearch").value).trim().toLowerCase();
}

function setFixMode(mode) {
  fix.mode = mode;
  $("fixTabRoute").classList.toggle("on", mode === "route");
  $("fixTabRoute").setAttribute("aria-selected", String(mode === "route"));
  $("fixTabGpx").classList.toggle("on", mode === "gpx");
  $("fixTabGpx").setAttribute("aria-selected", String(mode === "gpx"));
  $("fixPaneRoute").hidden = mode !== "route";
  $("fixPaneGpx").hidden = mode !== "gpx";
  renderFix();
}

$("fixTabRoute").addEventListener("click", () => setFixMode("route"));
$("fixTabGpx").addEventListener("click", () => setFixMode("gpx"));

async function fetchFixesForCells(cells) {
  const out = new Map();
  for (let i = 0; i < cells.length; i += 600) {
    const chunk = cells.slice(i, i + 600);
    const res = await fetch(`/fixes?cells=${encodeURIComponent(chunk.join(","))}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (res && Array.isArray(res.stops)) {
      for (const s of res.stops) out.set(s.id, s);
    }
  }
  return out;
}

$("fixGpxFile").addEventListener("change", async () => {
  const f = $("fixGpxFile").files[0];
  if (!f) return;
  if (f.size > 30e6) { banner("That file is over 30 MB; is it really a GPX?"); return; }
  $("fixForm").hidden = true;
  fix.gpxStops = [];
  fix.gpxName = f.name;
  fix.localGpxText = null;
  updateLocalGpxDownload();
  renderFix();
  sayFixGpx("Loading the stop map…");
  try {
    const text = await f.text();
    const index = await getTileIndex();
    const matched = await matchGpx(text, {
      routeId: "local",
      index,
      fetchTile: (c) => fetch(`${TILES}/${c}.json`).then((r) => { if (!r.ok) throw new Error(`map area ${c}: HTTP ${r.status}`); return r.json(); }),
      onProgress: (d, n) => sayFixGpx(`Finding stops: map area ${d} of ${n}…`),
    });
    const cells = [...new Set(matched.pois.map((p) => cellOf(p.lat, p.lon)))];
    const liveFixes = cells.length ? await fetchFixesForCells(cells) : new Map();

    // Collapse repeat passes (#p2, #p3) to one physical stop per row so each stop is easy to edit.
    const seen = new Set();
    const rows = [];
    for (const p of matched.pois) {
      const baseId = p.id.replace(PASS_SUFFIX, "");
      if (seen.has(baseId)) continue;
      seen.add(baseId);
      const live = liveFixes.get(baseId);
      rows.push({
        id: baseId,
        name: live?.name || p.name,
        category: live?.category || p.category,
        lat: live?.lat ?? p.lat,
        lon: live?.lon ?? p.lon,
        tz: live?.tz || p.tz,
        route_mile: p.routeMile,
        detour_m: p.detourM,
        hours: live ? live.hours : p.hours,
        hours_verified_at: live ? live.hoursVerifiedAt : p.hoursVerifiedAt,
        notes: live ? live.notes : p.notes,
        phone: live && live.phone !== undefined ? live.phone : (p.phone ?? null),
        closed: live ? !!live.closed : false,
        _fromLocalGpx: true,
      });
    }
    fix.localGpxText = text;
    fix.gpxStops = rows;
    updateLocalGpxDownload();
    const notes = [`Found ${rows.length} stops along ${matched.name || f.name} (${matched.lengthMi.toFixed(1)} mi). Your GPX stays on your device.`];
    if (matched.uncovered.length) {
      notes.push(`Part of this GPX is outside the current stop map (${index.sources.filter((s) => s.includes("/")).map((s) => s.split("/").pop().replace(/-/g, " ")).join(", ")}).`);
    }
    sayFixGpx(notes.join("\n"), matched.uncovered.length ? "err" : "ok");
    renderFix();
  } catch (e) {
    fix.localGpxText = null;
    fix.gpxStops = [];
    updateLocalGpxDownload();
    sayFixGpx("Couldn't read that GPX: " + e.message, "err");
    renderFix();
  }
});

$("fixDownloadLocalGpx").addEventListener("click", () => {
  if (!fix.localGpxText || !fix.gpxStops.length) return;
  try {
    const enriched = injectWaypointsIntoGpx(fix.localGpxText, fix.gpxStops, GPX_MAX_WAYPOINTS);
    const baseName = (fix.gpxName || "route").replace(/\.(gpx|xml)+$/i, "") || "route";
    const blob = new Blob([enriched], { type: "application/gpx+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${baseName}-pietown.gpx`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (e) {
    banner("Couldn't build GPX: " + e.message);
  }
});

async function loadFixRoutes(mine, opts = {}) {
  const cat = await fetch("/catalog").then((r) => r.json()).catch(() => ({ routes: [] }));
  const seen = new Set();
  fix.routes = [
    ...mine.map((r) => ({ id: r.id, name: `${r.name} (yours)`, published: Boolean(r.published_at) })),
    ...cat.routes.filter((r) => r.listed).map((r) => ({ id: r.id, name: r.name, published: true })),
  ].filter((r) => !seen.has(r.id) && seen.add(r.id));
  const keep = $("fixRoute").value;
  $("fixRoute").innerHTML = fix.routes.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join("");
  if (keep && fix.routes.some((r) => r.id === keep)) $("fixRoute").value = keep;
  updateRouteGpxDownload();
  if (fix.routes.length) await loadFixStops(opts);
}

async function loadFixStops(opts = {}) {
  if (!opts.keepForm) $("fixForm").hidden = true;
  if (fix.mode === "route") $("fixList").innerHTML = `<li class="dim">Loading stops…</li>`;
  try {
    const r = await api(`/papi/routes/${encodeURIComponent($("fixRoute").value)}/stops`);
    fix.stops = r.stops;
    fix.pending = new Set(r.pending.map((p) => p.stop_id));
    fix.route = r.route;
    if (fix.mode === "route") renderFix();
  } catch (e) {
    if (fix.mode === "route") $("fixList").innerHTML = `<li class="dim">${esc(e.message)}</li>`;
  }
}

function renderFix() {
  const sourceStops = activeFixStops();
  if (fix.mode === "route" && !fix.routes.length) {
    $("fixCoverage").hidden = true;
    $("fixCount").textContent = "";
    $("fixList").innerHTML = "";
    return;
  }
  if (fix.mode === "gpx" && !sourceStops.length) {
    $("fixCoverage").hidden = true;
    $("fixCount").textContent = "";
    $("fixList").innerHTML = `<li class="dim">Choose a GPX file above to list every stop along it — without uploading your route.</li>`;
    return;
  }
  renderCoverage(sourceStops);
  const q = activeFixQuery();
  const missing = $("fixMissing").checked;
  const rows = sourceStops.filter((s) => (!missing || (!s.hours && s.category !== "water" && !s.closed)) && (!q || s.name.toLowerCase().includes(q) || (s.notes || "").toLowerCase().includes(q) || (s.phone || "").toLowerCase().includes(q)));
  $("fixCount").textContent = `${rows.length} of ${sourceStops.length} stops`;
  const selectedId = !$("fixForm").hidden && fix.stop ? fix.stop.id : null;
  $("fixList").innerHTML = rows.slice(0, 300).map((s) => `<li data-id="${esc(s.id)}"${s.id === selectedId ? ' class="sel"' : ""}><div><div class="t">${esc(s.name)} ${fix.pending.has(s.id) ? `<span class="pt-status pt-status-unknown">Your fix is waiting</span>` : ""}</div>
    <div class="s">mi ${s.route_mile.toFixed(1)} · ${esc(s.category)}${s.closed ? " · closed" : ""} · ${s.hours ? esc(s.hours) : "no hours"}${!s.hours && s.phone ? ` · ${esc(s.phone)}` : ""}</div></div></li>`).join("")
    + (rows.length > 300 ? `<li class="dim">…${rows.length - 300} more: search to narrow down</li>` : "")
    || `<li class="dim">No stops match.</li>`;
}

function safeWebsiteHref(raw) {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && /\./.test(s)) return `https://${s}`;
  return null;
}

function renderContact(s) {
  const el = $("fxContact");
  el.replaceChildren();
  const parts = [];
  const phone = s.phone || s._phone;
  if (phone) {
    const tel = phone.replace(/[^\d+]/g, "");
    const span = document.createElement("span");
    span.append(document.createTextNode("Phone: "));
    if (/\d/.test(tel)) {
      const a = document.createElement("a");
      a.href = `tel:${tel}`;
      a.textContent = phone;
      span.append(a);
    } else {
      span.append(document.createTextNode(phone));
    }
    parts.push(span);
  }
  if (s._website) {
    const href = safeWebsiteHref(s._website);
    const span = document.createElement("span");
    span.append(document.createTextNode("Website: "));
    if (href) {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = s._website;
      span.append(a);
    } else {
      span.append(document.createTextNode(s._website));
    }
    parts.push(span);
  }
  if (!parts.length) { el.hidden = true; return; }
  parts.forEach((p, i) => {
    if (i > 0) el.append(document.createTextNode(" · "));
    el.append(p);
  });
  el.hidden = false;
}

function openFixForm(s, opts = {}) {
  fix.stop = s;
  $("fxName").textContent = s.name;
  $("fxPending").hidden = !(s._pending || fix.pending.has(s.id));
  const where = [s.category];
  if (s._town) where.push(s._town);
  if (typeof s.route_mile === "number") where.push(`mi ${s.route_mile.toFixed(1)}`);
  const fxWhere = $("fxWhere");
  fxWhere.replaceChildren(document.createTextNode(where.join(" · ") + " · "));
  const mapLink = document.createElement("a");
  mapLink.href = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(s.lat)}&mlon=${encodeURIComponent(s.lon)}#map=17/${encodeURIComponent(s.lat)}/${encodeURIComponent(s.lon)}`;
  mapLink.target = "_blank";
  mapLink.rel = "noopener";
  mapLink.textContent = "map";
  fxWhere.append(mapLink);

  $("fxNow").textContent = `Now: ${s.hours || "no hours"}${s.hours_verified_at ? ` (checked ${s.hours_verified_at})` : ""}${s.notes ? ` · ${s.notes}` : ""}${s.closed ? " · marked closed" : ""}`;
  renderContact(s);
  $("fxHours").value = s.hours || "";
  $("fxNotes").value = s.notes || "";
  $("fxPhone").value = s.phone || "";
  $("fxClosed").checked = !!s.closed;
  $("fxComment").value = "";
  $("fxMsg").textContent = "";
  $("fxPreview").textContent = "";
  $("fixForm").hidden = false;
  for (const li of $("fixList").children) li.classList.toggle("sel", li.dataset.id === s.id);
  $("fixForm").scrollIntoView({ behavior: "smooth", block: opts.scrollCenter ? "center" : "nearest" });
}

async function lookupAndOpenStop(target, opts = {}) {
  const params = new URLSearchParams({ id: target.id });
  if (typeof target.lat === "number" && typeof target.lon === "number") {
    params.set("lat", String(target.lat));
    params.set("lon", String(target.lon));
  }
  const r = await api(`/papi/stops/lookup?${params.toString()}`);
  const stop = {
    ...r.stop,
    _inDb: r.inDb,
    _phone: r.phone ?? null,
    _website: r.website ?? null,
    _town: r.town ?? null,
    _pending: !!r.pending,
  };
  if (typeof target.route_mile === "number") {
    stop.route_mile = target.route_mile;
  } else {
    const onRoute = fix.stops.find((x) => x.id === stop.id);
    if (onRoute && typeof onRoute.route_mile === "number") stop.route_mile = onRoute.route_mile;
  }
  if (r.pending) fix.pending.add(stop.id);
  openFixForm(stop, opts);
}

async function openDeepLinkedStop(target, routesPromise) {
  try {
    await routesPromise;
    await lookupAndOpenStop(target, { scrollCenter: true });
    clearPendingStop();
  } catch (e) {
    if (e.status !== 401) {
      clearPendingStop();
      banner("Couldn't open that stop: " + e.message);
    }
  }
}

$("fixRoute").addEventListener("change", () => { updateRouteGpxDownload(); loadFixStops(); });
$("fixSearch").addEventListener("input", renderFix);
$("fixGpxSearch").addEventListener("input", renderFix);
$("fixMissing").addEventListener("change", renderFix);
$("fixList").addEventListener("click", async (e) => {
  const li = e.target.closest("li[data-id]");
  if (!li) return;
  const s = activeFixStops().find((x) => x.id === li.dataset.id);
  if (!s) return;
  if (s._fromLocalGpx) {
    try {
      await lookupAndOpenStop(s);
    } catch (err) {
      if (err.status !== 401) banner("Couldn't open that stop: " + err.message);
    }
    return;
  }
  openFixForm(s);
});
$("fxCancel").addEventListener("click", () => {
  $("fixForm").hidden = true;
  for (const li of $("fixList").children) li.classList.remove("sel");
});

let fxTimer = null;
$("fxHours").addEventListener("input", () => { clearTimeout(fxTimer); fxTimer = setTimeout(fxPreview, 400); });
async function fxPreview() {
  const s = fix.stop, hours = $("fxHours").value.trim(), p = $("fxPreview");
  if (!s || !hours) { p.textContent = ""; return; }
  try {
    const from = fix.mode === "route" && fix.route?.race_start && fix.route.race_start > new Date().toISOString().slice(0, 10) ? fix.route.race_start : undefined;
    const r = await post("/papi/hours/preview", { hours, tz: s.tz, lat: s.lat, lon: s.lon, from, days: 7 });
    if (!r.ok) {
      p.className = "preview err";
      p.textContent = r.error;
      if (r.suggestion) {
        const b = document.createElement("button");
        b.type = "button"; b.className = "pt-fix"; b.textContent = `Use “${r.suggestion}”`;
        b.addEventListener("click", () => { $("fxHours").value = r.suggestion; fxPreview(); });
        p.append(document.createElement("br"), b);
      }
      return;
    }
    const lines = r.open.map(([a, b]) => `${a} → ${b.replace(/^.*?, .*?, /, "")}`);
    p.className = "preview dim";
    p.textContent = `Open, next 7 days${from ? " from the route's start" : ""}:\n` + (lines.join("\n") || "closed all week");
  } catch (e) { p.className = "preview err"; p.textContent = e.message; }
}

$("fixForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const s = fix.stop;
  const body = { comment: $("fxComment").value.trim() || null, source: document.querySelector("input[name=fxSource]:checked").value };
  const hours = $("fxHours").value.trim() || null, notes = $("fxNotes").value.trim() || null, phone = $("fxPhone").value.trim() || null, closed = $("fxClosed").checked;
  if (hours !== (s.hours || null)) body.hours = hours;
  if (notes !== (s.notes || null)) body.notes = notes;
  if (phone !== (s.phone || null)) body.phone = phone;
  if (closed !== !!s.closed) body.closed = closed;
  if (!("hours" in body || "notes" in body || "phone" in body || "closed" in body)) { $("fxMsg").textContent = "Nothing changed."; return; }
  if (s._inDb === false) { body.lat = s.lat; body.lon = s.lon; }
  $("fxMsg").textContent = "Sending…";
  try {
    const r = await post(`/papi/stops/suggest?id=${encodeURIComponent(s.id)}`, body);
    s._inDb = true;
    const onRoute = fix.stops.find((x) => x.id === s.id);
    const onGpx = fix.gpxStops.find((x) => x.id === s.id);
    if (r.result === "applied") {
      Object.assign(s, r.stop);
      if (onRoute) Object.assign(onRoute, r.stop);
      if (onGpx) Object.assign(onGpx, r.stop);
      banner(`Thanks! ${s.name} is updated${r.reason === "agreement" ? " (another rider reported the same)" : ""}. Devices and routes pick it up automatically.`, true);
    } else {
      fix.pending.add(s.id);
      s._pending = true;
      banner(r.held ? `Thanks! ${r.held.message}` : `Thanks! Your fix for ${s.name} is waiting for a second rider or a moderator.`, true);
    }
    $("fixForm").hidden = true;
    updateLocalGpxDownload();
    renderFix();
    api("/papi/me").then((m) => {
      if (m.stats) { currentStats = m.stats; renderImpact(m.stats); }
      loadLeaderboard();
    }).catch(() => {});
  } catch (e) {
    $("fxMsg").textContent = "Not sent: " + e.message;
    if (e.body?.suggestion) { $("fxHours").value = e.body.suggestion; fxPreview(); }
  }
});

$("logout").addEventListener("click", async () => { clearPendingStop(); await post("/auth/logout"); location.href = "/my/"; });
$("deleteMe").addEventListener("click", async () => {
  const prompt = currentProvider === "strava"
    ? "Delete your Pie Town account? Your routes leave the Karoo route list and Pie Town disconnects from Strava. Shared stop info stays."
    : "Delete your Pie Town account? Your routes leave the Karoo route list and your sign-in session is removed. Shared stop info stays.";
  if (!confirm(prompt)) return;
  const r = await api("/papi/me", { method: "DELETE" });
  location.href = "/my/?msg=" + encodeURIComponent(`Account deleted (${r.deletedRoutes} routes).`);
});

start();
