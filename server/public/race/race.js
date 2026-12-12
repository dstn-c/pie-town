// Race stops page (/race/ and /race/?id=<routeId>): stops along a race route with opening
// hours, and what a rider at a given mile and pace will find open. Stops only, no rider data.
import { ahead, gaps, sections } from "/race/race-core.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const LABEL = { open: "OPEN", closed: "CLOSED", unknown: "?" };
const KIND = { food: "Food", water: "Water", lodging: "Lodging", bike: "Bike" };
let file = null;

const minuteToDate = (m) => new Date(m * 60_000);
const fmt = (m, tz) => minuteToDate(m).toLocaleString([], { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" });
const fmtTime = (m, tz) => minuteToDate(m).toLocaleTimeString([], { timeZone: tz, hour: "numeric", minute: "2-digit" });
const mi = (x) => `${x < 10 ? x.toFixed(1) : Math.round(x)} mi`;

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

async function main() {
  const id = new URLSearchParams(location.search).get("id");
  try {
    const catalog = await getJson("/catalog");
    if (!id) return listRaces(catalog.routes);
    const route = catalog.routes.find((r) => r.id === id);
    if (!route) throw new Error(`No route called ${id}`);
    const latest = await getJson(`/${id}/latest.json`);
    file = await getJson(`/${id}/${latest.file}`);
    showRace(route);
  } catch (e) {
    $("msg").textContent = `Couldn't load: ${e.message}`;
  }
}

function listRaces(routes) {
  const races = routes.filter((r) => r.raceStart);
  const list = races.length ? races : routes;
  $("races").innerHTML = list.map((r) => `<li><a href="/race/?id=${encodeURIComponent(r.id)}"><b>${esc(r.name)}</b><br>
    <span class="dim">${r.stops} stops${r.lastStopMile ? ` over ${r.lastStopMile} miles` : ""}${r.raceStart ? ` · starts ${new Date(r.raceStart).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })}` : ""}</span></a></li>`).join("")
    || `<li class="dim">No race routes yet.</li>`;
  $("pick").hidden = false;
}

function showRace(route) {
  document.title = `${route.name} stops · Pie Town`;
  $("rName").textContent = route.name;
  const last = Math.max(...file.pois.map((p) => p.routeMile));
  $("rMeta").textContent = `${file.pois.length} stops over ${Math.round(last)} miles` +
    (route.raceStart ? ` · starts ${new Date(route.raceStart).toLocaleString([], { dateStyle: "long", timeStyle: "short" })}` : "") +
    ` · stop data updated ${new Date(file.generatedAt).toLocaleDateString()}`;
  // Default time: now, or the race start if the race hasn't started yet.
  const start = route.raceStart ? new Date(route.raceStart) : null;
  const at = start && start > new Date() ? start : new Date();
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
  $("wAt").value = local.toISOString().slice(0, 16);
  $("wMile").max = String(Math.ceil(last));
  $("watch").addEventListener("input", renderAhead);
  renderAhead();
  renderGaps();
  renderAll("");
  $("search").addEventListener("input", (e) => renderAll(e.target.value.trim().toLowerCase()));
  $("race").hidden = false;
}

function stopLine(p, extra = "") {
  const sub = [KIND[p.category] ?? p.category, `mile ${mi(p.routeMile).replace(" mi", "")}`, p.detourM > 150 ? `${mi(p.detourM / 1609.344)} off route` : "", p.hours ? esc(p.hours) : "no hours known", p.notes ? esc(p.notes) : ""]
    .filter(Boolean).join(" · ");
  return `<span class="name">${esc(p.name)}</span>${extra}<div class="sub">${sub}</div>`;
}

function renderAhead() {
  const mile = Number($("wMile").value) || 0;
  const mph = Math.max(1, Number($("wMph").value) || 8);
  const at = new Date($("wAt").value);
  const now = Math.floor((isNaN(at.getTime()) ? Date.now() : at.getTime()) / 60_000);
  const cats = new Set([...document.querySelectorAll(".cats input:checked")].map((i) => i.value));
  const rows = ahead(file, mile, now, mph, 15, cats);
  $("ahead").innerHTML = rows.length ? rows.map((r) => {
    const tz = r.poi.tz;
    const hint = r.state === "closed" && r.next ? ` · opens ${fmt(r.next, tz)}` : r.state === "open" && r.next ? ` · until ${fmtTime(r.next, tz)}` : "";
    const chip = `<span class="pt-status pt-status-${r.state}">${LABEL[r.state]}</span>`;
    return `<li><div class="when">${fmt(r.eta, tz)}<div class="sub">${mi(r.poi.routeMile - mile)}</div></div>
      <div class="what">${stopLine(r.poi, chip)}<div class="sub">${hint.slice(3)}</div></div></li>`;
  }).join("") : `<li class="dim">No stops ahead.</li>`;
}

function renderGaps() {
  $("gaps").innerHTML = ["food", "water", "lodging"].map((c) => {
    const g = gaps(file, c, 3);
    return `<div class="pt-card"><b>${KIND[c]}</b><ol>${g.map((x) => `<li>${mi(x.miles)}, mile ${Math.round(x.from)}–${Math.round(x.to)}</li>`).join("")}</ol></div>`;
  }).join("");
}

function renderAll(q) {
  $("all").innerHTML = sections(file, 100).map((s) => {
    const pois = q ? s.pois.filter((p) => `${p.name} ${p.notes ?? ""}`.toLowerCase().includes(q)) : s.pois;
    if (!pois.length) return "";
    return `<details class="sec"${q ? " open" : ""}><summary>Miles ${s.from}–${s.to} · ${pois.length} stops</summary><ol class="stops">${pois.map((p) => {
      return `<li><div class="when">mi ${Math.round(p.routeMile)}</div><div class="what">${stopLine(p)}</div></li>`;
    }).join("")}</ol></details>`;
  }).join("") || `<p class="dim">No stops match.</p>`;
}

main();
