// Pie Town admin page. Plain JS; talks to /api (Cloudflare Access protects both).
"use strict";
const $ = (id) => document.getElementById(id);
const state = { routes: [], route: null, stops: [], selected: null };

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { suggestion: body.suggestion });
  return body;
}

function banner(msg, ok = false) {
  const b = $("banner");
  b.textContent = msg;
  b.className = "banner" + (ok ? " ok" : "");
  b.hidden = !msg;
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const stopOf = (id) => state.stops.find((s) => s.id === id);
// One list row per stop (a stop on an out-and-back appears once, at its first pass).
const uniqueStops = () => { const seen = new Set(); return state.stops.filter((s) => !seen.has(s.id) && seen.add(s.id)); };

async function loadRoutes(selectId) {
  const { routes } = await api("/api/routes");
  state.routes = routes;
  $("route").innerHTML = routes.map((r) => `<option value="${esc(r.id)}">${esc(r.name || r.id)}</option>`).join("");
  if (!routes.length) { banner("No routes yet. Load one with `npm run seed` (server/README.md)."); return; }
  const id = selectId || new URLSearchParams(location.hash.slice(1)).get("route") || routes[0].id;
  $("route").value = routes.some((r) => r.id === id) ? id : routes[0].id;
  await loadRoute($("route").value);
}

function showRouteInfo() {
  const r = state.routes.find((x) => x.id === state.route.id) || state.route;
  const published = r.published_at ? `v${r.current_version} published ${new Date(r.published_at).toLocaleString()}` : "never published";
  const pending = r.changed_since && r.auto_publish !== 0 ? " · changes go out automatically within about an hour" : "";
  $("routeInfo").textContent = `${r.stops ?? ""} stops · ${r.missing_hours ?? "?"} missing hours · ${published}${pending}` + (r.race_start ? ` · hours from ${r.race_start} for ${r.race_days} days` : " · no race dates (no hours spans)");
  $("publish").disabled = !r.changed_since && !!r.published_at;
  $("autoPub").checked = r.auto_publish !== 0;
  $("autoPub").title = "Publish changes automatically once the route has been quiet for 30 minutes (checked hourly)";
  $("listed").checked = r.listed === 1;
  $("listed").title = "Show this route on the public Races page (recognized events only, not personal routes)";
  $("publish").textContent = r.changed_since || !r.published_at ? `Publish v${r.current_version + 1}` : "Published";
}

async function loadRoute(id) {
  const { route, stops } = await api(`/api/routes/${encodeURIComponent(id)}/stops`);
  state.route = route;
  state.stops = stops;
  location.hash = "route=" + encodeURIComponent(id);
  showRouteInfo();
  render();
}

function render() {
  const q = $("search").value.trim().toLowerCase();
  const cat = $("category").value;
  const missing = $("missing").checked;
  const rows = uniqueStops().filter((s) =>
    (!cat || s.category === cat) &&
    (!missing || (!s.hours && s.category !== "water" && !s.closed)) &&
    (!q || s.name.toLowerCase().includes(q) || (s.notes || "").toLowerCase().includes(q) || (s.phone || "").toLowerCase().includes(q)));
  $("count").textContent = `${rows.length} shown`;
  $("list").innerHTML = rows.map((s) => `
    <li data-id="${esc(s.id)}" class="${state.selected === s.id ? "sel" : ""}">
      <span class="mile">mi ${s.route_mile.toFixed(1)}</span>
      <span class="name">${esc(s.name)}</span>
      <span class="tag ${s.closed ? "closed" : esc(s.category)}">${s.closed ? "closed" : esc(s.category)}</span>
      <span class="hours">${s.hours ? esc(s.hours) : "<i>no hours</i>"}${!s.hours && s.phone ? " · " + esc(s.phone) : ""}${s.notes ? " · " + esc(s.notes) : ""}</span>
    </li>`).join("");
}

/** Error under the hours box, with a one-click fix when the server has a clean reading. */
function showError(message, suggestion) {
  const p = $("preview");
  p.className = "preview err";
  p.textContent = message;
  if (suggestion) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ghost";
    b.textContent = `Use “${suggestion}”`;
    b.addEventListener("click", () => { $("fHours").value = suggestion; preview(); });
    p.append(document.createElement("br"), b);
  }
}

let previewTimer = null;
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(preview, 350);
}

async function preview() {
  const s = stopOf(state.selected);
  const hours = $("fHours").value.trim();
  const p = $("preview");
  if (!s || !hours) { p.textContent = hours ? "" : "No hours: the Karoo shows “?” for this stop."; p.className = "preview dim"; return; }
  try {
    const from = state.route.race_start && state.route.race_start > new Date().toISOString().slice(0, 10) ? state.route.race_start : undefined;
    const r = await api("/api/hours/preview", { method: "POST", body: JSON.stringify({ hours, tz: s.tz, lat: s.lat, lon: s.lon, from, days: 7 }) });
    if (!r.ok) { showError(r.error, r.suggestion); return; }
    const lines = r.open.map(([a, b]) => `${a} → ${b.replace(/^.*?, .*?, /, "")}`);
    if (r.unknown.length) lines.push(...r.unknown.map(([a, b]) => `? ${a} → ${b}`));
    p.textContent = `Open (${s.tz}), next 7 days${from ? " from race start" : ""}:\n` + (lines.join("\n") || "closed all week");
    p.className = "preview dim";
  } catch (e) { p.textContent = e.message; p.className = "preview err"; }
}

function updateCallLink(phone) {
  const el = $("eCall");
  el.replaceChildren();
  if (!phone) return;
  const tel = String(phone).replace(/[^\d+]/g, "");
  if (!/\d{7,}/.test(tel)) return;
  const a = document.createElement("a");
  a.href = `tel:${tel}`;
  a.textContent = "Call";
  el.append(document.createTextNode("("), a, document.createTextNode(")"));
}

async function openEditor(id, keepMessage = false) {
  state.selected = id;
  render();
  const { stop, routes, changes } = await api(`/api/stops?id=${encodeURIComponent(id)}`);
  $("editor").hidden = false;
  $("eName").textContent = stop.name;
  $("eWhere").innerHTML = `${esc(stop.category)} · ${esc(stop.id)} · ${esc(stop.tz)} · ` +
    `<a href="https://www.openstreetmap.org/?mlat=${stop.lat}&mlon=${stop.lon}#map=17/${stop.lat}/${stop.lon}" target="_blank" rel="noopener">map</a>` +
    ` · on ${routes.map((r) => `${esc(r.route_id)} mi ${Number(r.route_mile).toFixed(1)}`).join(", ")}`;
  $("fName").value = stop.name;
  $("fHours").value = stop.hours || "";
  $("fSource").value = stop.hours_source || "";
  $("fVerified").value = stop.hours_verified_at || "";
  $("fNotes").value = stop.notes || "";
  $("fPhone").value = stop.phone || "";
  updateCallLink(stop.phone);
  $("fClosed").checked = !!stop.closed;
  if (!keepMessage) $("saveMsg").textContent = stop.updated_by && stop.updated_by !== "seed" ? `Last edit ${new Date(stop.updated_at).toLocaleString()} by ${stop.updated_by}` : "";
  $("history").innerHTML = changes.length
    ? changes.map((c) => `<li class="${c.reverted_by ? "reverted" : ""}">${new Date(c.at).toLocaleString()} · ${esc(c.by)}: ${esc(c.field)} ${c.old === null ? "" : `“${esc(c.old)}” → `}“${esc(c.new ?? "")}”` +
        (c.reverted_by ? ` <span class="dim">(undone)</span>` : ` <button type="button" class="ghost" data-revert="${c.seq}">Undo</button>`) + `</li>`).join("")
    : "<li>No edits yet</li>";
  preview();
}

async function save(ev) {
  ev.preventDefault();
  const id = state.selected;
  const body = {
    name: $("fName").value,
    hours: $("fHours").value.trim() || null,
    hoursSource: $("fSource").value || null,
    hoursVerifiedAt: $("fVerified").value || null,
    notes: $("fNotes").value.trim() || null,
    phone: $("fPhone").value.trim() || null,
    closed: $("fClosed").checked,
  };
  // Hours typed with no source chosen: let the server default it (phone call).
  if (body.hours && !body.hoursSource) delete body.hoursSource;
  $("saveMsg").textContent = "Saving…";
  try {
    const r = await api(`/api/stops?id=${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
    for (const s of state.stops) if (s.id === id) Object.assign(s, r.stop);
    $("saveMsg").textContent = r.changed.length ? `Saved: ${r.changed.join(", ")}` : "No changes";
    if (r.changed.length) {
      const route = state.routes.find((x) => x.id === state.route.id);
      if (route) route.changed_since = 1;
      showRouteInfo();
    }
    render();
    openEditor(id, true);
  } catch (e) {
    $("saveMsg").textContent = "Not saved";
    showError(e.message, e.suggestion);
  }
}

async function publish() {
  const r = state.route;
  if (!confirm(`Publish a new version of ${r.name || r.id}? Karoos following it will download it the next time they check.`)) return;
  $("publish").disabled = true;
  try {
    // Stops without precomputed hours are prepared a few at a time (CPU limits), then published.
    for (;;) {
      $("publish").textContent = "Publishing…";
      const res = await fetch(`/api/routes/${encodeURIComponent(r.id)}/publish`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        banner(`Published ${body.routeId} v${body.version}: ${body.pois} stops, ${body.expanded} with hours, ${(body.bytes / 1024).toFixed(0)} KB`, true);
        break;
      }
      if (res.status !== 409 || !body.needsPrepare) throw new Error(body.error || `HTTP ${res.status}`);
      let left = body.needsPrepare;
      const total = left;
      while (left > 0) {
        $("publish").textContent = `Preparing ${total - left}/${total}…`;
        const p = await api(`/api/routes/${encodeURIComponent(r.id)}/prepare`, { method: "POST" });
        if (p.built === 0) throw new Error("Preparing made no progress");
        left = p.remaining;
      }
    }
    await loadRoutes(r.id);
  } catch (e) { banner("Publish failed: " + e.message); showRouteInfo(); }
}

$("route").addEventListener("change", (e) => { $("editor").hidden = true; state.selected = null; loadRoute(e.target.value).catch((x) => banner(x.message)); });
for (const id of ["search", "category", "missing"]) $(id).addEventListener("input", render);
$("list").addEventListener("click", (e) => { const li = e.target.closest("li[data-id]"); if (li) openEditor(li.dataset.id).catch((x) => banner(x.message)); });
$("eClose").addEventListener("click", () => { $("editor").hidden = true; state.selected = null; render(); });
$("fHours").addEventListener("input", schedulePreview);
$("fPhone").addEventListener("input", () => updateCallLink($("fPhone").value));
$("today").addEventListener("click", () => { $("fVerified").value = new Date().toLocaleDateString("en-CA"); });
$("form").addEventListener("submit", save);
$("publish").addEventListener("click", publish);
$("autoPub").addEventListener("change", async (e) => {
  const on = e.target.checked;
  try {
    await api(`/api/routes/${encodeURIComponent(state.route.id)}/settings`, { method: "PATCH", body: JSON.stringify({ autoPublish: on }) });
    const r = state.routes.find((x) => x.id === state.route.id);
    if (r) r.auto_publish = on ? 1 : 0;
    showRouteInfo();
  } catch (x) { e.target.checked = !on; banner(x.message); }
});

$("listed").addEventListener("change", async (e) => {
  const on = e.target.checked;
  try {
    await api(`/api/routes/${encodeURIComponent(state.route.id)}/settings`, { method: "PATCH", body: JSON.stringify({ listed: on }) });
    const r = state.routes.find((x) => x.id === state.route.id);
    if (r) r.listed = on ? 1 : 0;
    showRouteInfo();
  } catch (x) { e.target.checked = !on; banner(x.message); }
});

$("history").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-revert]");
  if (!b) return;
  try {
    const r = await api("/api/changes/revert", { method: "POST", body: JSON.stringify({ seq: Number(b.dataset.revert) }) });
    for (const s of state.stops) if (s.id === state.selected) Object.assign(s, r.stop);
    const route = state.routes.find((x) => x.id === state.route.id);
    if (route && r.changed.length) route.changed_since = 1;
    showRouteInfo();
    render();
    await openEditor(state.selected, true);
    $("saveMsg").textContent = `Undone: ${r.changed.join(", ")}`;
  } catch (x) { $("saveMsg").textContent = x.message; }
});

// --- riders' suggestions --------------------------------------------------------
const FIELD_LABEL = { hours: "Hours", notes: "Notes", phone: "Phone", closed: "Closed", hours_source: "Source", hours_verified_at: "Verified", name: "Name" };
const show = (k, v) => (v === null || v === undefined || v === "" ? "—" : k === "closed" ? (v ? "yes" : "no") : String(v));

async function loadSuggestions() {
  const { suggestions } = await api("/api/suggestions?status=pending");
  $("sugBtn").innerHTML = `Suggestions${suggestions.length ? ` <span class="badge">${suggestions.length}</span>` : ""}`;
  $("sugList").innerHTML = suggestions.length ? suggestions.map((g) => {
    const f = JSON.parse(g.fields);
    const diff = Object.keys(f).filter((k) => ["hours", "notes", "phone", "closed"].includes(k))
      .map((k) => `${FIELD_LABEL[k]}: <del>${esc(show(k, g[k]))}</del> → <ins>${esc(show(k, f[k]))}</ins>`).join("\n");
    const how = f.hours_source ? ` · ${f.hours_source === "phone_call" ? "called them" : "was there"}` : "";
    const isBot = g.user_provider === "system";
    const isHuman = Boolean(g.user_id && g.user_name && !isBot);
    const who = isBot
      ? `Automated website import (${esc(g.user_name || "Pie Town Bot")})`
      : isHuman
        ? `${esc(g.user_name)} (#${g.user_id}) · ${g.user_applied} applied, ${g.user_rejected} rejected${g.trusted ? " · trusted" : ""}`
        : "deleted rider account";
    return `<li data-id="${g.id}">
      <div><b>${esc(g.stop_name)}</b> <span class="dim">${esc(g.category)} · ${esc(g.routes || "")}</span></div>
      <div class="diff">${diff}</div>
      <div class="dim">${who}${how} · ${new Date(g.created_at).toLocaleString()}${g.comment ? ` · “${esc(g.comment)}”` : ""}</div>
      <div class="row">
        <button class="primary" data-act="approve">Approve</button>
        ${isHuman ? `<button class="ghost" data-act="approve" data-trust="1">Approve + trust rider</button>` : ""}
        <button class="ghost" data-act="reject">Reject</button>
        ${isHuman ? `<button class="ghost" data-act="reject" data-block="1">Reject + block rider</button>` : ""}
      </div></li>`;
  }).join("") : `<li class="dim">Nothing waiting.</li>`;
}

async function loadAuto() {
  const { suggestions } = await api("/api/suggestions?status=auto");
  $("autoList").innerHTML = suggestions.length ? suggestions.map((g) => {
    const f = JSON.parse(g.fields);
    const diff = Object.keys(f).filter((k) => ["hours", "notes", "phone", "closed"].includes(k)).map((k) => `${FIELD_LABEL[k]}: <ins>${esc(show(k, f[k]))}</ins>`).join("\n");
    const how = g.decided_by === "agreement" ? "two riders agreed" : g.decided_by === "automod" ? "auto-moderated" : "trusted rider";
    const who = g.user_provider === "system"
      ? `Automated website import (${esc(g.user_name || "Pie Town Bot")})`
      : `${esc(g.user_name || "deleted rider account")}${g.user_id ? ` (#${g.user_id})` : ""}`;
    const undo = g.change_seq ? ` <button type="button" class="ghost" data-undo="${g.change_seq}">Undo</button>` : "";
    return `<li><div><b>${esc(g.stop_name)}</b> <span class="dim">${esc(g.category)} · ${esc(g.routes || "")}</span></div>
      <div class="diff">${diff}</div>
      <div class="dim">${who} · ${how} · ${new Date(g.created_at).toLocaleString()}${undo}</div></li>`;
  }).join("") : `<li class="dim">None.</li>`;
}
async function loadAutomodSetting() {
  try {
    const r = await api("/api/settings");
    $("autoMod").checked = !!r.automodEnabled;
  } catch {}
}
$("autoMod").addEventListener("change", async (e) => {
  const on = e.target.checked;
  try {
    await api("/api/settings", { method: "PATCH", body: JSON.stringify({ automodEnabled: on }) });
    banner(on ? "Auto-moderator enabled for low-risk rider fixes." : "Auto-moderator paused — new untrusted fixes will wait in Suggestions.", true);
  } catch (x) { e.target.checked = !on; banner(x.message); }
});
$("autoList").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-undo]");
  if (!b) return;
  try {
    await api("/api/changes/revert", { method: "POST", body: JSON.stringify({ seq: Number(b.dataset.undo) }) });
    await loadAuto();
    if (state.route) await loadRoute(state.route.id);
    banner("Auto-applied change undone.", true);
  } catch (x) { alert(x.message); }
});
$("sugBtn").addEventListener("click", async () => {
  $("sugDlg").showModal();
  loadAutomodSetting();
  await loadSuggestions().catch((e) => { $("sugList").innerHTML = `<li>${esc(e.message)}</li>`; });
  await loadAuto().catch((e) => { $("autoList").innerHTML = `<li>${esc(e.message)}</li>`; });
});
$("sugClose").addEventListener("click", () => $("sugDlg").close());
$("sugList").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const id = Number(b.closest("li").dataset.id);
  if (b.dataset.block && !confirm("Block this rider? Their pending suggestions are rejected and they can't sign in again.")) return;
  try {
    await api("/api/suggestions", { method: "POST", body: JSON.stringify({ id, action: b.dataset.act, trust: !!b.dataset.trust, block: !!b.dataset.block }) });
    await loadSuggestions();
    if (b.dataset.act === "approve") await loadRoute(state.route.id);
  } catch (x) { alert(x.message); }
});

loadSuggestions().catch(() => {});
loadRoutes().catch((e) => banner(e.message.includes("Access") || e.message.includes("signed in")
  ? "Admin is locked: " + e.message : "Couldn't load: " + e.message));

// --- Race holds (src/races.ts) ---
async function loadRaces() {
  const { races } = await api("/api/races");
  const now = new Date().toISOString();
  $("raceList").innerHTML = races.length ? races.map((r) => {
    const live = r.starts_at <= now && r.ends_at > now;
    const state = live ? "<b>on now</b>" : r.ends_at <= now ? (r.released_at ? "ended, fixes settled" : "ended") : "upcoming";
    return `<li data-id="${esc(r.id)}"><div><b>${esc(r.name)}</b> <span class="dim">${esc(r.route_name || r.route_id)} · ${state}</span></div>
      <div class="dim">${new Date(r.starts_at).toLocaleString()} → ${new Date(r.ends_at).toLocaleString()}</div>
      <div><button class="ghost" data-act="delete">Remove</button></div></li>`;
  }).join("") : `<li class="dim">No races yet.</li>`;
}
$("raceBtn").addEventListener("click", async () => {
  $("raceRoute").innerHTML = state.routes.map((r) => `<option value="${esc(r.id)}">${esc(r.name || r.id)}</option>`).join("");
  $("raceDlg").showModal();
  await loadRaces().catch((e) => { $("raceList").innerHTML = `<li>${esc(e.message)}</li>`; });
});
$("raceClose").addEventListener("click", () => $("raceDlg").close());
$("raceForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = Object.fromEntries(f.entries());
  body.startsAt = new Date(body.startsAt).toISOString();
  body.endsAt = new Date(body.endsAt).toISOString();
  try {
    await api("/api/races", { method: "POST", body: JSON.stringify(body) });
    $("raceMsg").textContent = "Saved.";
    await loadRaces();
  } catch (err) { $("raceMsg").textContent = err.message; }
});
$("raceList").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act=delete]");
  if (!b) return;
  const id = b.closest("li").dataset.id;
  if (!confirm(`Remove the ${id} hold? Fixes it held stay in Suggestions.`)) return;
  try { await api(`/api/races?id=${encodeURIComponent(id)}`, { method: "DELETE" }); await loadRaces(); }
  catch (err) { banner(err.message); }
});
