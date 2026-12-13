// Race stops page (/race/ and /race/?id=<routeId>): interactive course map, mileage slider,
// stops along a race route with opening hours, and what a rider at a given mile and pace will find open.
import {
  ahead,
  boundsAroundRider,
  buildCourseLine,
  createProjection,
  gaps,
  geoBounds,
  minutesBetween,
  nearestMileOnCourse,
  positionAtMile,
  ribbonBins,
  sections,
  splitCourseAtMile,
  statusAt,
} from "/race/race-core.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function telHref(phone) {
  if (!phone || typeof phone !== "string") return null;
  const clean = phone.replace(/[^\d+]/g, "");
  return /\d{7,}/.test(clean) ? `tel:${clean}` : null;
}
function phoneHtml(phone) {
  if (!phone) return "";
  const href = telHref(phone);
  return href ? `<a class="tel-link" href="${href}">${esc(phone)}</a>` : esc(phone);
}
const LABEL = { open: "OPEN", closed: "CLOSED", unknown: "?" };
const KIND = { food: "Food", water: "Water", lodging: "Lodging", bike: "Bike" };
const SVG_NS = "http://www.w3.org/2000/svg";
const MAP_W = 720;
const MAP_H = 340;

let file = null;
let courseLine = [];
let fullBounds = null;
let lastMile = 0;
let zoomMode = "full"; // "full" | "rider"
let selectedStopId = null;
let lastProjectedCourse = [];
let isDragging = false;

const minuteToDate = (m) => new Date(m * 60_000);
const fmt = (m, tz) => minuteToDate(m).toLocaleString([], { timeZone: tz, weekday: "short", hour: "numeric", minute: "2-digit" });
const fmtTime = (m, tz) => minuteToDate(m).toLocaleTimeString([], { timeZone: tz, hour: "numeric", minute: "2-digit" });
const mi = (x) => `${x < 10 ? x.toFixed(1) : Math.round(x)} mi`;
const fmtMileNum = (x) => (x < 100 ? x.toFixed(1) : Math.round(x).toLocaleString());

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

async function getOptionalJson(url) {
  try {
    const r = await fetch(url);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function main() {
  const id = new URLSearchParams(location.search).get("id");
  try {
    const catalog = await getJson("/catalog");
    if (!id) return listRaces(catalog.routes);
    const route = catalog.routes.find((r) => r.id === id);
    if (!route) throw new Error(`No route called ${id}`);
    const [latest, trackRes] = await Promise.all([
      getJson(`/${id}/latest.json`),
      getOptionalJson(`/${id}/track.json`),
    ]);
    file = await getJson(`/${id}/${latest.file}`);
    courseLine = buildCourseLine(file.pois, trackRes?.track ?? null);
    fullBounds = geoBounds(courseLine);
    showRace(route);
  } catch (e) {
    $("msg").textContent = `Couldn't load: ${e.message}`;
  }
}

function listRaces(routes) {
  // Only routes a moderator marked as recognized events; personal routes stay in /catalog for Karoos.
  const list = routes.filter((r) => r.listed)
    .sort((a, b) => (a.raceStart || "9999").localeCompare(b.raceStart || "9999") || a.name.localeCompare(b.name));
  $("races").innerHTML = list.map((r) => `<li><a href="/race/?id=${encodeURIComponent(r.id)}"><b>${esc(r.name)}</b><br>
    <span class="dim">${r.stops} stops${r.lastStopMile ? ` over ${r.lastStopMile} miles` : ""}${r.raceStart ? ` · starts ${new Date(r.raceStart).toLocaleDateString([], { month: "long", day: "numeric", year: "numeric" })}` : ""} · ID: <code>${esc(r.id)}</code></span></a></li>`).join("")
    || `<li class="dim">No race routes yet.</li>`;
  $("pick").hidden = false;
}

function showRace(route) {
  document.title = `${route.name} stops · Pie Town`;
  $("rName").textContent = route.name;
  lastMile = Math.max(...file.pois.map((p) => p.routeMile), courseLine.length ? courseLine[courseLine.length - 1].mile : 0, 1);
  $("rMeta").textContent = `${file.pois.length} stops over ${Math.round(lastMile).toLocaleString()} miles` +
    (route.raceStart ? ` · starts ${new Date(route.raceStart).toLocaleString([], { dateStyle: "long", timeStyle: "short" })}` : "") +
    ` · stop data updated ${new Date(file.generatedAt).toLocaleDateString()}`;
  $("rIdCode").textContent = route.id;
  $("rIdBar").hidden = false;
  $("rIdCopy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(route.id);
      $("rIdCopy").textContent = "Copied";
      setTimeout(() => { $("rIdCopy").textContent = "Copy"; }, 1800);
    } catch {
      prompt("Copy Route ID:", route.id);
    }
  });
  renderCoverage();
  // Default time: now, or the race start if the race hasn't started yet.
  const start = route.raceStart ? new Date(route.raceStart) : null;
  const at = start && start > new Date() ? start : new Date();
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
  $("wAt").value = local.toISOString().slice(0, 16);

  const maxCeil = Math.ceil(lastMile);
  $("wMile").max = String(maxCeil);
  const slider = $("wMileSlider");
  slider.max = String(maxCeil);
  slider.step = lastMile > 500 ? "1" : "0.5";
  slider.value = "0";
  renderTicks(maxCeil);

  slider.addEventListener("input", () => {
    const v = clampMile(Number(slider.value));
    $("wMile").value = String(v);
    selectedStopId = null;
    renderAllLive();
  });

  $("watch").addEventListener("input", () => {
    const v = clampMile(Number($("wMile").value));
    slider.value = String(v);
    renderAllLive();
  });

  if (courseLine.length >= 2 && fullBounds) {
    $("mapWrap").hidden = false;
    setupMapInteractions();
  }
  setupRibbonInteractions();

  renderAllLive();
  renderGaps();
  renderAll("");
  $("search").addEventListener("input", (e) => renderAll(e.target.value.trim().toLowerCase()));
  $("race").hidden = false;
}

function renderCoverage() {
  const seen = new Set();
  let expected = 0;
  let withHours = 0;
  let callable = 0;
  for (const p of file.pois) {
    if (p.category === "water") continue;
    const base = String(p.id || "").replace(/#p\d+$/, "");
    if (base && seen.has(base)) continue;
    if (base) seen.add(base);
    expected++;
    if (p.hours) withHours++;
    else if (p.phone) callable++;
  }
  if (!expected) return;
  const missing = expected - withHours;
  const pct = Math.round((withHours / expected) * 100);
  $("rCovLabel").textContent = `Hours coverage: ${withHours.toLocaleString()} of ${expected.toLocaleString()} food, lodging & bike stops`;
  $("rCovPct").textContent = `${pct}%`;
  $("rCovBar").max = expected;
  $("rCovBar").value = withHours;
  $("rCovSub").textContent = missing === 0
    ? "Every food, lodging & bike stop has opening hours!"
    : `${missing.toLocaleString()} still missing hours${callable ? ` (${callable.toLocaleString()} have a phone number you can call)` : ""}.`;
  $("rCoverage").hidden = false;
}

function clampMile(m) {
  if (!Number.isFinite(m) || m < 0) return 0;
  const max = Math.ceil(lastMile);
  return Math.min(max, Math.round(m * 10) / 10);
}

function setMile(m) {
  const clamped = clampMile(m);
  $("wMile").value = String(clamped);
  $("wMileSlider").value = String(clamped);
  renderAllLive();
}

function renderTicks(maxCeil) {
  const marks = [0, 0.25, 0.5, 0.75, 1];
  $("wMileTicks").innerHTML = marks.map((frac, idx) => {
    const val = Math.round(maxCeil * frac);
    const label = idx === 0 ? "Start" : idx === marks.length - 1 ? `${val.toLocaleString()} mi` : `${val.toLocaleString()}`;
    return `<span>${label}</span>`;
  }).join("");
}

function currentInputs() {
  const mile = clampMile(Number($("wMile").value) || 0);
  const mph = Math.max(1, Number($("wMph").value) || 8);
  const at = new Date($("wAt").value);
  const now = Math.floor((isNaN(at.getTime()) ? Date.now() : at.getTime()) / 60_000);
  const cats = new Set([...document.querySelectorAll(".cats input:checked")].map((i) => i.value));
  return { mile, mph, now, cats };
}

function renderAllLive() {
  const state = currentInputs();
  const rows = ahead(file, state.mile, state.now, state.mph, 15, state.cats);
  const pct = lastMile > 0 ? Math.min(100, Math.round((state.mile / lastMile) * 100)) : 0;
  $("wMileReadout").textContent = `Mile ${fmtMileNum(state.mile)} of ${Math.round(lastMile).toLocaleString()} · ${pct}%`;
  renderAheadList(rows, state.mile);
  renderStopRibbon(state);
  if (!$("mapWrap").hidden) {
    renderMap(state, rows);
  }
}

function stopLine(p, extra = "") {
  const sub = [
    KIND[p.category] ?? p.category,
    `mile ${mi(p.routeMile).replace(" mi", "")}`,
    p.detourM > 150 ? `${mi(p.detourM / 1609.344)} off route` : "",
    p.hours ? esc(p.hours) : "no hours known",
    p.phone ? phoneHtml(p.phone) : "",
    p.notes ? esc(p.notes) : "",
  ].filter(Boolean).join(" · ");
  return `<span class="name">${esc(p.name)}</span>${extra}<div class="sub">${sub}</div>`;
}

function renderAheadList(rows, mile) {
  $("ahead").innerHTML = rows.length ? rows.map((r) => {
    const tz = r.poi.tz;
    const hint = r.state === "closed" && r.next ? ` · opens ${fmt(r.next, tz)}` : r.state === "open" && r.next ? ` · until ${fmtTime(r.next, tz)}` : "";
    const chip = `<span class="pt-status pt-status-${r.state}">${LABEL[r.state]}</span>`;
    return `<li><div class="when">${fmt(r.eta, tz)}<div class="sub">${mi(r.poi.routeMile - mile)}</div></div>
      <div class="what">${stopLine(r.poi, chip)}<div class="sub">${hint.slice(3)}</div></div></li>`;
  }).join("") : `<li class="dim">No stops ahead.</li>`;
}

function setupMapInteractions() {
  const svg = $("raceMap");
  const fullBtn = $("mapZoomFull");
  const riderBtn = $("mapZoomRider");

  const setZoom = (mode) => {
    zoomMode = mode;
    fullBtn.classList.toggle("on", mode === "full");
    fullBtn.setAttribute("aria-pressed", String(mode === "full"));
    riderBtn.classList.toggle("on", mode === "rider");
    riderBtn.setAttribute("aria-pressed", String(mode === "rider"));
    renderAllLive();
  };
  fullBtn.addEventListener("click", () => setZoom("full"));
  riderBtn.addEventListener("click", () => setZoom("rider"));

  const clientToSvg = (e) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: ((e.clientX - rect.left) / rect.width) * MAP_W,
      y: ((e.clientY - rect.top) / rect.height) * MAP_H,
    };
  };

  const updateFromPointer = (e) => {
    if (!lastProjectedCourse.length) return;
    const pt = clientToSvg(e);
    const m = nearestMileOnCourse(lastProjectedCourse, pt.x, pt.y);
    const step = lastMile > 500 ? 1 : 0.5;
    const snapped = Math.round(m / step) * step;
    selectedStopId = null;
    setMile(snapped);
  };

  svg.addEventListener("pointerdown", (e) => {
    const stopEl = e.target.closest?.("[data-stop-id]");
    if (stopEl) {
      selectedStopId = stopEl.getAttribute("data-stop-id");
      renderAllLive();
      return;
    }
    isDragging = true;
    svg.classList.add("dragging");
    svg.setPointerCapture?.(e.pointerId);
    updateFromPointer(e);
  });

  svg.addEventListener("pointermove", (e) => {
    if (!isDragging) return;
    updateFromPointer(e);
  });

  const endDrag = (e) => {
    if (!isDragging) return;
    isDragging = false;
    svg.classList.remove("dragging");
    try { svg.releasePointerCapture?.(e.pointerId); } catch {}
  };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointercancel", endDrag);
}

function el(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== null) node.textContent = text;
  return node;
}

function niceStep(span, targetLines = 4) {
  const raw = span / Math.max(1, targetLines);
  const pow = 10 ** Math.floor(Math.log10(Math.max(1e-6, raw)));
  const norm = raw / pow;
  const mult = norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10;
  return mult * pow;
}

function niceScaleMiles(milesPerPx) {
  const targetMiles = milesPerPx * 95;
  const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
  let best = steps[0];
  for (const s of steps) {
    if (s <= targetMiles * 1.25) best = s;
  }
  return best;
}

function pathFromProjected(pts) {
  if (!pts.length) return "";
  return pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
}

function renderMap(state, aheadRows) {
  const svg = $("raceMap");
  const activeBounds = zoomMode === "rider"
    ? (boundsAroundRider(courseLine, state.mile, aheadRows) || fullBounds)
    : fullBounds;
  const proj = createProjection(activeBounds, MAP_W, MAP_H, 28);
  if (!proj) return;

  lastProjectedCourse = courseLine.map((pt) => ({ ...proj.toXY(pt.lat, pt.lon), mile: pt.mile }));
  const { ridden, remaining } = splitCourseAtMile(courseLine, state.mile);
  const riddenXY = ridden.map((pt) => proj.toXY(pt.lat, pt.lon));
  const remainingXY = remaining.map((pt) => proj.toXY(pt.lat, pt.lon));

  const frag = document.createDocumentFragment();

  // 1. Subtle geographic graticule
  const latStep = niceStep(activeBounds.maxLat - activeBounds.minLat, 3);
  const lonStep = niceStep(activeBounds.maxLon - activeBounds.minLon, 4);
  const startLat = Math.ceil(activeBounds.minLat / latStep) * latStep;
  for (let lat = startLat; lat <= activeBounds.maxLat; lat += latStep) {
    const { y } = proj.toXY(lat, activeBounds.minLon);
    if (y < 14 || y > MAP_H - 14) continue;
    frag.appendChild(el("line", { class: "grid-line", x1: 0, y1: y.toFixed(1), x2: MAP_W, y2: y.toFixed(1) }));
    const lbl = `${Math.abs(lat).toFixed(latStep < 1 ? 1 : 0)}°${lat >= 0 ? "N" : "S"}`;
    frag.appendChild(el("text", { class: "grid-label", x: 8, y: (y - 3).toFixed(1) }, lbl));
  }
  const startLon = Math.ceil(activeBounds.minLon / lonStep) * lonStep;
  for (let lon = startLon; lon <= activeBounds.maxLon; lon += lonStep) {
    const { x } = proj.toXY(activeBounds.minLat, lon);
    if (x < 32 || x > MAP_W - 24) continue;
    frag.appendChild(el("line", { class: "grid-line", x1: x.toFixed(1), y1: 0, x2: x.toFixed(1), y2: MAP_H }));
    const lbl = `${Math.abs(lon).toFixed(lonStep < 1 ? 1 : 0)}°${lon <= 0 ? "W" : "E"}`;
    frag.appendChild(el("text", { class: "grid-label", x: (x + 4).toFixed(1), y: MAP_H - 8 }, lbl));
  }

  // 2. Remaining + ridden course polylines + generous invisible drag hit-target
  if (remainingXY.length >= 2) {
    frag.appendChild(el("path", { class: "track-remaining", d: pathFromProjected(remainingXY) }));
  }
  if (riddenXY.length >= 2) {
    frag.appendChild(el("path", { class: "track-ridden", d: pathFromProjected(riddenXY) }));
  }
  if (lastProjectedCourse.length >= 2) {
    frag.appendChild(el("path", { class: "track-hit", d: pathFromProjected(lastProjectedCourse) }));
  }

  // 3. Start & Finish markers
  const startPt = lastProjectedCourse[0];
  const endPt = lastProjectedCourse[lastProjectedCourse.length - 1];
  if (startPt) {
    frag.appendChild(el("circle", { class: "endpoint-ring", cx: startPt.x.toFixed(1), cy: startPt.y.toFixed(1), r: 8 }));
    frag.appendChild(el("text", { class: "endpoint-text", x: startPt.x.toFixed(1), y: startPt.y.toFixed(1) }, "S"));
  }
  if (endPt) {
    frag.appendChild(el("circle", { class: "endpoint-ring", cx: endPt.x.toFixed(1), cy: endPt.y.toFixed(1), r: 8 }));
    frag.appendChild(el("text", { class: "endpoint-text", x: endPt.x.toFixed(1), y: endPt.y.toFixed(1) }, "F"));
  }

  // 4. Stop dots along the route (color-coded by status at ETA for upcoming stops)
  const aheadById = new Map(aheadRows.map((r) => [r.poi.id, r]));
  const visiblePois = file.pois.filter((p) => state.cats.has(p.category) && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  // Thin out dense background dots on 1,000+ stop routes in Full route mode, always keeping ahead + selected stops.
  const stride = zoomMode === "full" && visiblePois.length > 260 ? Math.ceil(visiblePois.length / 220) : 1;
  let selectedInfo = null;

  for (let i = 0; i < visiblePois.length; i++) {
    const p = visiblePois[i];
    const aheadRow = aheadById.get(p.id);
    const isSelected = selectedStopId === p.id;
    if (stride > 1 && !aheadRow && !isSelected && i % stride !== 0) continue;

    const pt = proj.toXY(p.lat, p.lon);
    if (pt.x < -12 || pt.x > MAP_W + 12 || pt.y < -12 || pt.y > MAP_H + 12) continue;

    const passed = p.routeMile < state.mile;
    let status = "unknown";
    let eta = state.now;
    let nextChange = null;
    if (aheadRow) {
      status = aheadRow.state;
      eta = aheadRow.eta;
      nextChange = aheadRow.next;
    } else if (!passed) {
      eta = Math.round(state.now + minutesBetween(state.mile, p.routeMile, state.mph));
      const st = statusAt(p, file.hoursWindow, eta);
      status = st.state;
      nextChange = st.next;
    } else {
      const st = statusAt(p, file.hoursWindow, state.now);
      status = st.state;
    }

    if (isSelected) {
      selectedInfo = { poi: p, status, eta, next: nextChange, passed };
    }

    const r = isSelected ? 6.5 : aheadRow ? 4.8 : passed ? 2.6 : 3.2;
    const cls = `stop-dot ${status}${passed ? " passed" : ""}${aheadRow ? " ahead" : ""}${isSelected ? " selected" : ""}`;
    const dot = el("circle", {
      class: cls,
      cx: pt.x.toFixed(1),
      cy: pt.y.toFixed(1),
      r,
      "data-stop-id": p.id,
    });
    const title = el("title", {}, `${p.name} · mi ${fmtMileNum(p.routeMile)} · ${LABEL[status]}`);
    dot.appendChild(title);
    frag.appendChild(dot);
  }

  // 5. Draggable rider pin + floating mile badge
  const riderPos = positionAtMile(courseLine, state.mile);
  if (riderPos) {
    const rxy = proj.toXY(riderPos.lat, riderPos.lon);
    frag.appendChild(el("circle", { class: "rider-halo", cx: rxy.x.toFixed(1), cy: rxy.y.toFixed(1), r: 15 }));
    frag.appendChild(el("circle", { class: "rider-dot", cx: rxy.x.toFixed(1), cy: rxy.y.toFixed(1), r: 6.5 }));

    const badgeText = `mi ${fmtMileNum(state.mile)}`;
    const badgeW = badgeText.length * 6.8 + 14;
    const badgeH = 20;
    const bx = Math.max(8, Math.min(MAP_W - badgeW - 8, rxy.x + 11));
    const by = Math.max(8, Math.min(MAP_H - badgeH - 8, rxy.y - 24));
    frag.appendChild(el("rect", { class: "rider-tag-bg", x: bx.toFixed(1), y: by.toFixed(1), width: badgeW.toFixed(1), height: badgeH, rx: 4 }));
    frag.appendChild(el("text", { class: "rider-tag-text", x: (bx + 7).toFixed(1), y: (by + 13.5).toFixed(1) }, badgeText));
  }

  // 6. North-up compass badge (top-right)
  const cx = MAP_W - 24;
  const cy = 26;
  frag.appendChild(el("circle", { class: "compass-bg", cx, cy, r: 15 }));
  frag.appendChild(el("path", { class: "compass-arrow", d: `M${cx} ${cy - 11} L${cx - 4} ${cy - 2} L${cx} ${cy - 4.5} L${cx + 4} ${cy - 2} Z` }));
  frag.appendChild(el("text", { class: "compass-label", x: cx, y: cy + 9 }, "N"));

  // 7. Dynamic mile scale bar (bottom-right)
  const scaleMi = niceScaleMiles(proj.milesPerPx);
  const scalePx = Math.max(24, Math.min(140, scaleMi / proj.milesPerPx));
  const sx2 = MAP_W - 14;
  const sx1 = sx2 - scalePx;
  const sy = MAP_H - 14;
  frag.appendChild(el("path", { class: "scale-line", d: `M${sx1.toFixed(1)} ${sy - 4} V${sy} H${sx2.toFixed(1)} V${sy - 4}` }));
  frag.appendChild(el("text", { class: "scale-label", x: ((sx1 + sx2) / 2).toFixed(1), y: sy - 6, "text-anchor": "middle" }, `${scaleMi} mi`));

  svg.replaceChildren(frag);
  renderMapHint(selectedInfo, aheadRows, state.mile);
}

function setupRibbonInteractions() {
  const ribbon = $("stopRibbon");
  if (!ribbon) return;
  let draggingRibbon = false;
  const setFromClientX = (clientX) => {
    const rect = ribbon.getBoundingClientRect();
    if (!rect.width) return;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const step = lastMile > 500 ? 1 : 0.5;
    const snapped = Math.round((frac * lastMile) / step) * step;
    selectedStopId = null;
    setMile(snapped);
  };
  ribbon.addEventListener("pointerdown", (e) => {
    draggingRibbon = true;
    ribbon.setPointerCapture?.(e.pointerId);
    setFromClientX(e.clientX);
  });
  ribbon.addEventListener("pointermove", (e) => {
    if (!draggingRibbon) return;
    setFromClientX(e.clientX);
  });
  const end = (e) => {
    if (!draggingRibbon) return;
    draggingRibbon = false;
    try { ribbon.releasePointerCapture?.(e.pointerId); } catch {}
  };
  ribbon.addEventListener("pointerup", end);
  ribbon.addEventListener("pointercancel", end);
}

function renderStopRibbon(state) {
  const ribbon = $("stopRibbon");
  if (!ribbon || !file || lastMile <= 0) return;
  const W = 720;
  const H = 34;
  const bins = ribbonBins(file, state.mile, state.now, state.mph, lastMile, state.cats, 144);
  const maxBin = Math.max(1, ...bins.map((b) => b.total));
  const frag = document.createDocumentFragment();

  // Highlight longest food/water gap subtly along the ribbon
  const topFoodGap = state.cats.has("food") ? gaps(file, "food", 1)[0] : null;
  if (topFoodGap && topFoodGap.miles >= Math.max(15, lastMile * 0.05)) {
    const gx1 = (topFoodGap.from / lastMile) * W;
    const gx2 = (topFoodGap.to / lastMile) * W;
    const gapRect = el("rect", { class: "ribbon-gap", x: gx1.toFixed(1), y: 1, width: Math.max(2, gx2 - gx1).toFixed(1), height: H - 2 });
    gapRect.appendChild(el("title", {}, `Longest food gap: ${mi(topFoodGap.miles)} (mi ${Math.round(topFoodGap.from)}–${Math.round(topFoodGap.to)})`));
    frag.appendChild(gapRect);
  }

  // Baseline
  frag.appendChild(el("line", { class: "ribbon-base", x1: 0, y1: H - 4, x2: W, y2: H - 4 }));

  // Stop density bars left-to-right (Start -> Finish)
  const bw = W / bins.length;
  for (const b of bins) {
    if (b.total === 0) continue;
    const norm = Math.sqrt(b.total / maxBin);
    const bh = Math.max(5, Math.round(norm * (H - 8)));
    const bx = b.index * bw + 0.5;
    const rect = el("rect", {
      class: `ribbon-bar ${b.state}${b.passed ? " passed" : ""}`,
      x: bx.toFixed(1),
      y: (H - 4 - bh).toFixed(1),
      width: Math.max(1.5, bw - 1).toFixed(1),
      height: bh,
    });
    rect.appendChild(
      el("title", {}, `mi ${Math.round(b.fromMile)}–${Math.round(b.toMile)}: ${b.total} stop${b.total === 1 ? "" : "s"} (${b.open} open, ${b.closed} closed, ${b.unknown} ?)`),
    );
    frag.appendChild(rect);
  }

  // Rider cursor marker
  const rx = Math.max(2, Math.min(W - 2, (state.mile / lastMile) * W));
  frag.appendChild(el("line", { class: "ribbon-cursor", x1: rx.toFixed(1), y1: 0, x2: rx.toFixed(1), y2: H }));
  frag.appendChild(el("polygon", { class: "ribbon-cursor-cap", points: `${(rx - 4.5).toFixed(1)},0 ${(rx + 4.5).toFixed(1)},0 ${rx.toFixed(1)},6` }));

  ribbon.replaceChildren(frag);
}

function renderMapHint(selectedInfo, aheadRows, mile) {
  const hint = $("mapHint");
  if (selectedInfo) {
    const p = selectedInfo.poi;
    const tz = p.tz;
    const statusText = selectedInfo.passed
      ? `passed (${mi(mile - p.routeMile)} back)`
      : `${LABEL[selectedInfo.status]} at ${fmt(selectedInfo.eta, tz)}`;
    hint.innerHTML = `<span><b>${esc(p.name)}</b> · ${KIND[p.category] ?? p.category} · mi ${fmtMileNum(p.routeMile)} · ${esc(statusText)}${p.hours ? ` · ${esc(p.hours)}` : ""}${p.phone ? ` · ${phoneHtml(p.phone)}` : ""}</span>` +
      `<button type="button" class="jump-btn" id="mapJumpStop">Set rider here</button>`;
    $("mapJumpStop")?.addEventListener("click", () => {
      selectedStopId = null;
      setMile(p.routeMile);
    });
    return;
  }
  const next = aheadRows[0];
  if (next) {
    const dist = mi(next.poi.routeMile - mile);
    hint.innerHTML = `<span>Next stop: <b>${esc(next.poi.name)}</b> (${dist} ahead · ${LABEL[next.state]} at ${fmt(next.eta, next.poi.tz)})</span><span>Drag on map or slide bar</span>`;
  } else {
    hint.textContent = "Drag on the map or slide the mile bar to inspect stops along the course.";
  }
}

function renderGaps() {
  $("gaps").innerHTML = ["food", "water", "lodging"].map((c) => {
    const g = gaps(file, c, 3);
    return `<div class="pt-card"><b>${KIND[c]}</b><ol>${g.map((x) =>
      `<li><button type="button" class="gap-jump" data-jump-mile="${Math.round(x.from)}">${mi(x.miles)}, mile ${Math.round(x.from)}–${Math.round(x.to)}</button></li>`,
    ).join("")}</ol></div>`;
  }).join("");
  for (const btn of $("gaps").querySelectorAll(".gap-jump")) {
    btn.addEventListener("click", () => {
      selectedStopId = null;
      setMile(Number(btn.getAttribute("data-jump-mile")) || 0);
      $("mapWrap").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }
}

function renderAll(q) {
  $("all").innerHTML = sections(file, 100).map((s) => {
    const pois = q ? s.pois.filter((p) => `${p.name} ${p.notes ?? ""} ${p.phone ?? ""}`.toLowerCase().includes(q)) : s.pois;
    if (!pois.length) return "";
    return `<details class="sec"${q ? " open" : ""}><summary>Miles ${s.from}–${s.to} · ${pois.length} stops</summary><ol class="stops">${pois.map((p) => {
      return `<li><div class="when">mi ${Math.round(p.routeMile)}</div><div class="what">${stopLine(p)}</div></li>`;
    }).join("")}</ol></details>`;
  }).join("") || `<p class="dim">No stops match.</p>`;
}

main();
