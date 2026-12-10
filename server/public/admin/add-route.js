// "Add route" on the admin page (PLAN §5b phase 2): GPX → stops found in the browser from
// the map tiles (/tiles/v2) → route and stops sent to /api in chunks → ready to publish.
import { matchGpx } from "../js/match.js";

const $ = (id) => document.getElementById(id);
const TILES = "/tiles/v2";
const CHUNK_BYTES = 60_000;
let gpxText = null;
let found = null;
let idEdited = false;

const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
const say = (msg, cls = "") => { $("aResult").textContent = msg; $("aResult").className = "preview " + cls; };

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

async function api(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(b.error || `HTTP ${r.status}`), { status: r.status, body: b });
  return b;
}

function reset() {
  found = null;
  $("aSave").disabled = true;
  $("aFind").disabled = !gpxText;
  $("aMsg").textContent = "";
}

$("addRoute").addEventListener("click", () => { $("addDlg").showModal(); });
$("addClose").addEventListener("click", () => $("addDlg").close());
$("aId").addEventListener("input", () => { idEdited = true; reset(); });
$("aName").addEventListener("input", () => { if (!idEdited) $("aId").value = slug($("aName").value); });

$("aFile").addEventListener("change", async () => {
  reset();
  gpxText = null;
  $("aRoute").textContent = "";
  const f = $("aFile").files[0];
  if (!f) return;
  if (f.size > 30e6) { say("That file is over 30 MB; is it really a GPX?", "err"); return; }
  gpxText = await f.text();
  const name = (/<name>\s*(?:<!\[CDATA\[)?([^<\]]+)/.exec(gpxText) || [])[1]?.trim() || f.name.replace(/\.(gpx|xml)+$/i, "");
  if (!$("aName").value) { $("aName").value = name; if (!idEdited) $("aId").value = slug(name); }
  $("aFind").disabled = false;
  say("");
  find();
});

async function find() {
  if (!gpxText) return;
  $("aFind").disabled = true;
  say("Loading the stop map…");
  try {
    const index = await getJson(`${TILES}/index.json`).catch(() => { throw new Error("The stop map isn't on this server yet (run npm run tiles, then deploy)."); });
    const t0 = performance.now();
    found = await matchGpx(gpxText, {
      routeId: $("aId").value || "new-route",
      index,
      fetchTile: (c) => getJson(`${TILES}/${c}.json`),
      onProgress: (d, n) => say(`Finding stops: map area ${d} of ${n}…`),
    });
    const by = found.report.byCategory;
    $("aRoute").textContent = `${found.lengthMi.toFixed(1)} mi · ${Math.round(found.gainM * 3.28084).toLocaleString()} ft climbing · ${found.points.toLocaleString()} points`;
    const lines = [
      `${found.pois.length} stops: food ${by.food}, water ${by.water}, lodging ${by.lodging}, bike ${by.bike} (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
      `${found.report.missingHours.length} without hours: you can add them after.`,
    ];
    if (found.uncovered.length) lines.push(`⚠ Part of this route is outside the stop map (${found.uncovered.length} map areas): stops there are missing. Covered: ${index.sources.filter((s) => s.includes("/")).join(", ")}.`);
    if (!found.pois.length) lines.push("No stops found. Is the route inside the covered regions?");
    say(lines.join("\n"), found.uncovered.length || !found.pois.length ? "err" : "ok");
    $("aSave").disabled = !found.pois.length;
  } catch (e) {
    say("Couldn't read the route: " + e.message, "err");
    found = null;
  } finally {
    $("aFind").disabled = false;
  }
}
$("aFind").addEventListener("click", find);

function chunks(pois) {
  const out = [];
  let cur = [], size = 0;
  for (const p of pois) {
    const n = JSON.stringify(p).length + 1;
    if (cur.length && (size + n > CHUNK_BYTES || cur.length >= 300)) { out.push(cur); cur = []; size = 0; }
    cur.push(p); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

$("addForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!found) return;
  const id = $("aId").value.trim();
  const body = { id, name: $("aName").value.trim(), raceStart: $("aStart").value || null, raceDays: Number($("aDays").value) || 45, track: found.track, lengthMi: found.lengthMi };
  $("aSave").disabled = true;
  $("aFind").disabled = true;
  try {
    try {
      await api("/api/routes", body);
    } catch (e) {
      if (!e.body?.exists || !confirm(`A route called "${id}" already exists. Replace its stop list with this GPX? Stop edits are kept.`)) throw e;
      await api("/api/routes", { ...body, replace: true });
    }
    const parts = chunks(found.pois);
    let fresh = 0;
    for (let i = 0; i < parts.length; i++) {
      $("aMsg").textContent = `Saving stops ${i + 1}/${parts.length}…`;
      fresh += (await api(`/api/routes/${encodeURIComponent(id)}/import`, { pois: parts[i] })).newStops;
    }
    $("addDlg").close();
    await window.loadRoutes(id);
    window.banner(`Added ${body.name}: ${found.pois.length} stops (${fresh} new to Pie Town, ${found.pois.length - fresh} shared with other routes). Check the list, then Publish to put it in the Karoo's route list.`, true);
    $("addForm").reset(); gpxText = null; found = null; idEdited = false; $("aRoute").textContent = ""; say("");
  } catch (e) {
    $("aMsg").textContent = "Not saved: " + e.message;
    $("aSave").disabled = false;
  } finally {
    $("aFind").disabled = !gpxText;
  }
});
