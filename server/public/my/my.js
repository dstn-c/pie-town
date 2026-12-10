// "My routes" (PLAN §5b phase 3): riders sign in with Strava, pick a saved route or upload a
// GPX, the browser finds the stops from the stop map, and the server rebuilds each stop from
// that map itself before saving. Then it publishes, and the route is in the Karoo's list.
import { cellOf, matchGpx } from "../js/match.js";

const $ = (id) => document.getElementById(id);
const TILES = "/tiles/v2";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
let found = null;
let gpxText = null;
let stravaPage = 1;

function banner(msg, ok = false) {
  $("banner").textContent = msg;
  $("banner").className = "banner" + (ok ? " ok" : "");
  $("banner").hidden = !msg;
}
const say = (msg, cls = "") => { $("result").textContent = msg; $("result").className = "preview " + cls; };

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  if (res.status === 401 && path !== "/papi/me") { location.reload(); throw new Error("Signed out"); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status, body });
  return body;
}
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body ?? {}) });

async function start() {
  const q = new URLSearchParams(location.search);
  if (q.get("error")) banner(q.get("error"));
  if (q.get("msg")) banner(q.get("msg"), true);
  if (q.size) history.replaceState(null, "", "/my/");
  let me;
  try {
    me = await api("/papi/me");
  } catch (e) {
    if (e.status !== 401) banner("Couldn't load: " + e.message);
    $("signedOut").hidden = false;
    return;
  }
  $("who").textContent = `Signed in with Strava as ${me.user.name || "you"}`;
  $("signedIn").hidden = false;
  showMine(me.routes);
  loadStrava();
}

function showMine(routes) {
  $("mine").innerHTML = routes.length ? routes.map((r) => {
    const state = r.published_at ? `v${r.current_version} on the Karoo list${r.changed_since ? " · changes not published" : ""}` : "not published yet";
    return `<li data-id="${esc(r.id)}"><div><div class="t">${esc(r.name)}</div>
      <div class="s">${r.stops} stops${r.length_mi ? ` · ${r.length_mi} mi` : ""} · ${state}${r.race_start ? ` · hours from ${esc(r.race_start)}` : ""}</div></div>
      <div>${r.changed_since || !r.published_at ? `<button class="primary" data-act="publish">Publish</button> ` : ""}<button class="ghost" data-act="delete">Delete</button></div></li>`;
  }).join("") : `<li class="dim">None yet. Add one below.</li>`;
}

async function refreshMine() { showMine((await api("/papi/me")).routes); }

$("mine").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const id = b.closest("li").dataset.id;
  const name = b.closest("li").querySelector(".t").textContent;
  try {
    if (b.dataset.act === "delete") {
      if (!confirm(`Delete "${name}"? It leaves the Karoo route list (Karoos that downloaded it keep their copy).`)) return;
      await api(`/papi/routes/${encodeURIComponent(id)}`, { method: "DELETE" });
      banner(`Deleted ${name}.`, true);
    } else {
      b.disabled = true;
      const r = await publish(id, (m) => { b.textContent = m; });
      banner(`Published ${name} v${r.version}. On your Karoo: Pie Town → Choose a route.`, true);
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

// --- Strava routes -------------------------------------------------------------

async function loadStrava(more = false) {
  if (!more) { stravaPage = 1; $("stravaList").innerHTML = `<li class="dim">Loading your Strava routes…</li>`; }
  try {
    const r = await api(`/papi/strava/routes?page=${stravaPage}`);
    const items = r.routes.map((x) => `<li data-id="${esc(x.id)}" data-name="${esc(x.name)}"><div><div class="t">${esc(x.name)}</div>
      <div class="s">${x.miles} mi · ${x.climbFt.toLocaleString()} ft${x.private ? " · private" : ""}${x.type === "run" ? " · run" : ""}</div></div></li>`).join("");
    if (!more) $("stravaList").innerHTML = items || `<li class="dim">No saved routes on Strava. Make one there (or upload a GPX).</li>`;
    else $("stravaList").insertAdjacentHTML("beforeend", items);
    $("more").hidden = !r.more;
  } catch (e) {
    $("stravaList").innerHTML = `<li class="dim">${esc(e.message)}</li>`;
  }
}
$("more").addEventListener("click", () => { stravaPage++; loadStrava(true); });

$("stravaList").addEventListener("click", async (e) => {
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

// --- GPX upload ---------------------------------------------------------------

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
    for (const t of ["tabStrava", "tabGpx"]) $(t).classList.toggle("on", t === tab);
    $("paneStrava").hidden = pane !== "paneStrava";
    $("paneGpx").hidden = pane !== "paneGpx";
  });
}

// --- find + save --------------------------------------------------------------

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
    const index = await fetch(`${TILES}/index.json`).then((r) => { if (!r.ok) throw new Error("The stop map isn't available right now."); return r.json(); });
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
    banner(`${name} is ready (${r.pois} stops). On your Karoo: Pie Town → Choose a route. Updates reach it automatically.`, true);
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

$("logout").addEventListener("click", async () => { await post("/auth/logout"); location.href = "/my/"; });
$("deleteMe").addEventListener("click", async () => {
  if (!confirm("Delete your Pie Town account? Your routes leave the Karoo route list and Pie Town disconnects from Strava. Shared stop info stays.")) return;
  const r = await api("/papi/me", { method: "DELETE" });
  location.href = "/my/?msg=" + encodeURIComponent(`Account deleted (${r.deletedRoutes} routes).`);
});

start();
