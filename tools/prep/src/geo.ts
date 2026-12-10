// Small geodesy helpers. Distances are in metres. Accurate enough for
// segment lengths of a few km (local equirectangular projection).

export interface LatLon {
  lat: number;
  lon: number;
}

const EARTH_R = 6371008.8;
const RAD = Math.PI / 180;
export const M_PER_MILE = 1609.344;
export const M_PER_DEG_LAT = EARTH_R * RAD;

export function haversineM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Projects `p` to metres in a plane centred on `origin`. */
function toXY(p: LatLon, origin: LatLon): [number, number] {
  return [
    (p.lon - origin.lon) * M_PER_DEG_LAT * Math.cos(origin.lat * RAD),
    (p.lat - origin.lat) * M_PER_DEG_LAT,
  ];
}

/**
 * Nearest point on segment a→b to p.
 * Returns the fraction t ∈ [0,1] along the segment and the distance in metres.
 */
export function nearestOnSegment(
  p: LatLon,
  a: LatLon,
  b: LatLon,
): { t: number; distM: number } {
  const [ax, ay] = toXY(a, p);
  const [bx, by] = toXY(b, p);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx;
  const y = ay + t * dy;
  return { t, distM: Math.hypot(x, y) };
}

/** Douglas–Peucker simplification. Returns the indices of the kept points. */
export function simplifyIndices(points: LatLon[], toleranceM: number): number[] {
  const n = points.length;
  if (n <= 2) return points.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxD = -1;
    let maxI = -1;
    for (let i = first + 1; i < last; i++) {
      const d = nearestOnSegment(points[i], points[first], points[last]).distM;
      if (d > maxD) {
        maxD = d;
        maxI = i;
      }
    }
    if (maxD > toleranceM) {
      keep[maxI] = 1;
      stack.push([first, maxI], [maxI, last]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}
