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

const EARTH_MILES = 3958.7613;

/** Great-circle distance in statute miles between two WGS84 points. */
export function haversineMiles(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Builds an ordered course polyline `[{ lat, lon, mile }, ...]` from a stored track
 * (`[[lat, lon], ...]`) or, when no track is stored, from the route's POIs ordered by `routeMile`.
 */
export function buildCourseLine(pois, rawTrack = null) {
  const validPois = (pois || [])
    .filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon) && Number.isFinite(p?.routeMile))
    .sort((a, b) => a.routeMile - b.routeMile);
  const lastPoiMile = validPois.length ? validPois[validPois.length - 1].routeMile : 0;

  if (Array.isArray(rawTrack) && rawTrack.length >= 2) {
    const pts = [];
    let cum = 0;
    for (const pair of rawTrack) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const lat = Number(pair[0]);
      const lon = Number(pair[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (pts.length > 0) {
        const prev = pts[pts.length - 1];
        cum += haversineMiles(prev.lat, prev.lon, lat, lon);
      }
      pts.push({ lat, lon, mile: cum });
    }
    if (pts.length >= 2) {
      // Scale track mileage gently to match the route file's mile markers when both are non-zero.
      if (cum > 0 && lastPoiMile > 0) {
        const scale = lastPoiMile / cum;
        for (const pt of pts) pt.mile *= scale;
      }
      return pts;
    }
  }

  const out = [];
  for (const p of validPois) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.lat - p.lat) < 1e-6 && Math.abs(prev.lon - p.lon) < 1e-6 && Math.abs(prev.mile - p.routeMile) < 1e-3) {
      continue;
    }
    out.push({ lat: p.lat, lon: p.lon, mile: p.routeMile });
  }
  return out;
}

/** Interpolates `{ lat, lon, mile }` along `courseLine` for any mile in `[first, last]`. */
export function positionAtMile(courseLine, mile) {
  if (!courseLine || courseLine.length === 0) return null;
  if (courseLine.length === 1 || mile <= courseLine[0].mile) {
    return { ...courseLine[0], mile: Math.max(0, mile) };
  }
  const last = courseLine[courseLine.length - 1];
  if (mile >= last.mile) return { ...last, mile: last.mile };
  // Binary search for segment [lo, lo + 1] spanning `mile`.
  let lo = 0;
  let hi = courseLine.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (courseLine[mid].mile <= mile) lo = mid;
    else hi = mid - 1;
  }
  const a = courseLine[lo];
  const b = courseLine[lo + 1];
  const span = b.mile - a.mile;
  const t = span > 0 ? Math.max(0, Math.min(1, (mile - a.mile) / span)) : 0;
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lon: a.lon + (b.lon - a.lon) * t,
    mile,
  };
}

/** Splits `courseLine` into `{ ridden, remaining }` polylines at `mile`. */
export function splitCourseAtMile(courseLine, mile) {
  if (!courseLine || courseLine.length === 0) return { ridden: [], remaining: [] };
  const pos = positionAtMile(courseLine, mile);
  const ridden = [];
  const remaining = [];
  for (const pt of courseLine) {
    if (pt.mile <= mile) ridden.push(pt);
    else remaining.push(pt);
  }
  if (pos) {
    const lastR = ridden[ridden.length - 1];
    if (!lastR || lastR.mile < pos.mile) ridden.push(pos);
    const firstRem = remaining[0];
    if (!firstRem || firstRem.mile > pos.mile) remaining.unshift(pos);
  }
  return { ridden, remaining };
}

/** Computes padded geographic bounds `[minLat, maxLat, minLon, maxLon]` for a set of points. */
export function geoBounds(points) {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const p of points || []) {
    if (!Number.isFinite(p?.lat) || !Number.isFinite(p?.lon)) continue;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  if (!Number.isFinite(minLat)) return null;
  // Ensure non-degenerate bounds for very short or single-point routes.
  if (maxLat - minLat < 0.02) { minLat -= 0.01; maxLat += 0.01; }
  if (maxLon - minLon < 0.02) { minLon -= 0.01; maxLon += 0.01; }
  return { minLat, maxLat, minLon, maxLon };
}

/** Computes a zoomed geographic window around the rider and their next upcoming stops. */
export function boundsAroundRider(courseLine, mile, aheadRows = []) {
  const pos = positionAtMile(courseLine, mile);
  if (!pos) return geoBounds(courseLine);
  const sample = [pos];
  const lastAheadMile = aheadRows.length ? aheadRows[aheadRows.length - 1].poi.routeMile : mile + 50;
  const maxMile = Math.max(mile + 25, lastAheadMile);
  const minMile = Math.max(0, mile - (maxMile - mile) * 0.18);
  for (const pt of courseLine) {
    if (pt.mile >= minMile && pt.mile <= maxMile) sample.push(pt);
  }
  for (const r of aheadRows) sample.push(r.poi);
  const b = geoBounds(sample);
  if (!b) return null;
  const latPad = Math.max(0.06, (b.maxLat - b.minLat) * 0.16);
  const lonPad = Math.max(0.08, (b.maxLon - b.minLon) * 0.16);
  return {
    minLat: b.minLat - latPad,
    maxLat: b.maxLat + latPad,
    minLon: b.minLon - lonPad,
    maxLon: b.maxLon + lonPad,
  };
}

/**
 * Projects WGS84 coordinates into a 2D SVG viewport using cos(midLat)-corrected equirectangular
 * scaling so north-south and east-west distances keep true aspect ratio.
 */
export function createProjection(bounds, width, height, pad = 28) {
  if (!bounds) return null;
  const midLat = (bounds.minLat + bounds.maxLat) / 2;
  const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const spanX = Math.max(1e-5, (bounds.maxLon - bounds.minLon) * cosLat);
  const spanY = Math.max(1e-5, bounds.maxLat - bounds.minLat);
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const drawW = spanX * scale;
  const drawH = spanY * scale;
  const offX = (width - drawW) / 2;
  const offY = (height - drawH) / 2;
  const milesPerDegLat = 69.055;
  const milesPerPx = milesPerDegLat / scale;

  return {
    bounds,
    width,
    height,
    scale,
    milesPerPx,
    toXY(lat, lon) {
      return {
        x: offX + (lon - bounds.minLon) * cosLat * scale,
        y: offY + (bounds.maxLat - lat) * scale,
      };
    },
  };
}

/**
 * Projects a pointer coordinate `(x, y)` in SVG viewport space onto the closest segment of
 * `projectedPoints` (`[{ x, y, mile }, ...]`) and returns the interpolated course mile.
 */
export function nearestMileOnCourse(projectedPoints, x, y) {
  if (!projectedPoints || projectedPoints.length === 0) return 0;
  if (projectedPoints.length === 1) return projectedPoints[0].mile;
  let bestDist2 = Infinity;
  let bestMile = projectedPoints[0].mile;
  for (let i = 0; i < projectedPoints.length - 1; i++) {
    const a = projectedPoints[i];
    const b = projectedPoints[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = 0;
    if (len2 > 0) {
      t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2));
    }
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const d2 = (x - px) ** 2 + (y - py) ** 2;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestMile = a.mile + (b.mile - a.mile) * t;
    }
  }
  return bestMile;
}

/**
 * Buckets visible stops left-to-right across `[0, lastMile]` into `bins` columns for the
 * horizontal stop-density ribbon above the mileage slider. Each bin records count, whether it's
 * behind the rider (`passed`), and its dominant status (`open` > `unknown` > `closed`).
 */
export function ribbonBins(file, mile, now, mph, lastMile, categories = null, bins = 120) {
  const total = Math.max(1, Number(lastMile) || 1);
  const count = Math.max(10, Math.min(300, Math.floor(bins)));
  const out = Array.from({ length: count }, (_, i) => ({
    index: i,
    fromMile: (i / count) * total,
    toMile: ((i + 1) / count) * total,
    open: 0,
    closed: 0,
    unknown: 0,
    total: 0,
    passed: ((i + 0.5) / count) * total < mile,
    state: "empty",
  }));

  for (const p of file?.pois || []) {
    if (!Number.isFinite(p?.routeMile)) continue;
    if (categories && !categories.has(p.category)) continue;
    const idx = Math.max(0, Math.min(count - 1, Math.floor((p.routeMile / total) * count)));
    const b = out[idx];
    const eta = p.routeMile >= mile ? Math.round(now + minutesBetween(mile, p.routeMile, mph)) : now;
    const { state } = statusAt(p, file.hoursWindow, eta);
    b[state]++;
    b.total++;
  }

  for (const b of out) {
    if (b.total === 0) b.state = "empty";
    else if (b.open > 0) b.state = "open";
    else if (b.unknown > 0) b.state = "unknown";
    else b.state = "closed";
  }
  return out;
}
