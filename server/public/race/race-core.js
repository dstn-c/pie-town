// Pure helpers for the race page (tested in server/test/race-page.test.ts). No DOM.
// Route files: PLAN §6. Times are UTC epoch minutes; open/openUnknown are [start, end) pairs.

export const MPH = 1.609344; // km per mile

/** "open" | "closed" | "unknown" at minute m, plus when it next changes (minute) if known. */
export function statusAt(poi, window, m) {
  if (!poi.open || !window || m < window[0] || m >= window[1]) return { state: "unknown", next: null };
  for (const [s, e] of poi.openUnknown || []) if (m >= s && m < e) return { state: "unknown", next: e };
  for (const [s, e] of poi.open) {
    if (m >= s && m < e) return { state: "open", next: e };
    if (s > m) return { state: "closed", next: s };
  }
  return { state: "closed", next: null };
}

/** Minutes of riding from mile a to mile b at an average speed (mph, stops included). */
export const minutesBetween = (fromMile, toMile, mph) => ((toMile - fromMile) / mph) * 60;

/**
 * The stops ahead of a rider at [mile] at minute [now], with arrival minute and status there.
 * Stops on several passes appear once per pass (route files list each pass as its own POI).
 */
export function ahead(file, mile, now, mph, limit = 12, categories = null) {
  return file.pois
    .filter((p) => p.routeMile >= mile && (!categories || categories.has(p.category)))
    .sort((a, b) => a.routeMile - b.routeMile)
    .slice(0, limit)
    .map((p) => {
      const eta = Math.round(now + minutesBetween(mile, p.routeMile, mph));
      return { poi: p, eta, ...statusAt(p, file.hoursWindow, eta) };
    });
}

/** Longest stretches with no stop of [category] (miles), longest first. */
export function gaps(file, category, top = 5) {
  const miles = file.pois.filter((p) => p.category === category).map((p) => p.routeMile).sort((a, b) => a - b);
  const last = Math.max(...file.pois.map((p) => p.routeMile), 0);
  const points = [0, ...miles, last];
  const out = [];
  for (let i = 1; i < points.length; i++) out.push({ from: points[i - 1], to: points[i], miles: points[i] - points[i - 1] });
  return out.sort((a, b) => b.miles - a.miles).slice(0, top);
}

/** Group POIs into ~[size]-mile sections for the full list. */
export function sections(file, size = 100) {
  const out = new Map();
  for (const p of [...file.pois].sort((a, b) => a.routeMile - b.routeMile)) {
    const k = Math.floor(p.routeMile / size) * size;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(p);
  }
  return [...out.entries()].map(([from, pois]) => ({ from, to: from + size, pois }));
}
