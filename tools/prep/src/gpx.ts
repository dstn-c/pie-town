// Minimal GPX reader: track points (all tracks and segments, in file order),
// falling back to route points, plus waypoints. No XML dependency: GPX is a
// flat, well-known format and we only need a handful of elements.

export interface GpxPoint {
  lat: number;
  lon: number;
  ele: number | null;
}

export interface GpxWaypoint extends GpxPoint {
  name: string | null;
  type: string | null;
  cmt: string | null;
  desc: string | null;
}

export interface Gpx {
  name: string | null;
  points: GpxPoint[];
  waypoints: GpxWaypoint[];
}

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return XML_ENTITIES[e.toLowerCase()] ?? m;
    })
    .trim();
}

function attr(tagText: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tagText);
  return m ? (m[2] ?? m[3]) : null;
}

function child(body: string, name: string): string | null {
  const m = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(body);
  return m ? decodeXml(m[1]) : null;
}

function readPoints(xml: string, tag: string): Array<GpxPoint & { body: string }> {
  const re = new RegExp(`<${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag}>)`, "g");
  const out: Array<GpxPoint & { body: string }> = [];
  for (const m of xml.matchAll(re)) {
    const lat = Number(attr(m[1], "lat"));
    const lon = Number(attr(m[1], "lon"));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error(`GPX: <${tag}> without a valid lat/lon: ${m[0].slice(0, 80)}`);
    }
    const body = m[2] ?? "";
    const eleText = child(body, "ele");
    const ele = eleText === null || eleText === "" ? null : Number(eleText);
    out.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null, body });
  }
  return out;
}

export function parseGpx(xml: string): Gpx {
  if (!/<gpx\b/.test(xml)) throw new Error("Not a GPX file (no <gpx> element)");
  // Strip comments so commented-out points are ignored.
  xml = xml.replace(/<!--[\s\S]*?-->/g, "");

  let raw = readPoints(xml, "trkpt");
  if (raw.length === 0) raw = readPoints(xml, "rtept");
  if (raw.length < 2) throw new Error("GPX has fewer than 2 track/route points");

  // Drop consecutive duplicates (common at segment joins).
  const points: GpxPoint[] = [];
  for (const { lat, lon, ele } of raw) {
    const prev = points[points.length - 1];
    if (prev && prev.lat === lat && prev.lon === lon) continue;
    points.push({ lat, lon, ele });
  }

  const waypoints: GpxWaypoint[] = readPoints(xml, "wpt").map(({ lat, lon, ele, body }) => ({
    lat,
    lon,
    ele,
    name: child(body, "name"),
    type: child(body, "type"),
    cmt: child(body, "cmt"),
    desc: child(body, "desc"),
  }));

  // Name: first <trk>/<rte> name, else metadata name.
  const trk = /<(trk|rte)\b[^>]*>([\s\S]*?)<\/\1>/.exec(xml);
  const name = (trk && child(trk[2].split(/<(?:trkseg|rtept)\b/)[0], "name")) ?? child(xml.split(/<(?:trk|rte|wpt)\b/)[0], "name");

  return { name, points, waypoints };
}
