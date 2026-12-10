package pietown.core.match

import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * Finds stops along a route on the Karoo (PLAN §5c): the same rules as the website and the
 * prep tool (tools/prep/src/route.ts SegmentIndex.snap + build.ts), so the same route gives
 * the same stops, route miles and detours wherever it's matched.
 */
class RouteLine(val points: List<LatLon>) {
    val cumDistM = DoubleArray(points.size)
    init {
        require(points.size >= 2) { "a route needs at least two points" }
        for (i in 1 until points.size) {
            val a = points[i - 1]; val b = points[i]
            cumDistM[i] = cumDistM[i - 1] + Geo.haversineM(a.lat, a.lon, b.lat, b.lon)
        }
    }
    val lengthM: Double get() = cumDistM.last()

    /** The point [alongM] metres from the start (clamped to the route). */
    fun pointAt(alongM: Double): LatLon {
        if (alongM <= 0) return points.first()
        if (alongM >= lengthM) return points.last()
        var lo = 0
        var hi = cumDistM.size - 1
        while (hi - lo > 1) {
            val mid = (lo + hi) ushr 1
            if (cumDistM[mid] <= alongM) lo = mid else hi = mid
        }
        val span = cumDistM[hi] - cumDistM[lo]
        val t = if (span > 0) (alongM - cumDistM[lo]) / span else 0.0
        return LatLon(points[lo].lat + t * (points[hi].lat - points[lo].lat), points[lo].lon + t * (points[hi].lon - points[lo].lon))
    }
}

/** One time a route passes within the corridor of a point. */
data class Pass(val alongM: Double, val distM: Double)

/** Grid of route segments (segment i = point i → i+1) keyed by 0.01° cells. */
class SegmentIndex(private val route: RouteLine) {
    private val cells = HashMap<Long, MutableList<Int>>()

    private fun key(r: Int, c: Int) = (r.toLong() shl 32) or (c.toLong() and 0xffffffffL)

    init {
        val pts = route.points
        for (i in 0 until pts.size - 1) {
            val a = pts[i]; val b = pts[i + 1]
            val i0 = floor(min(a.lat, b.lat) / CELL_DEG).toInt()
            val i1 = floor(max(a.lat, b.lat) / CELL_DEG).toInt()
            val j0 = floor(min(a.lon, b.lon) / CELL_DEG).toInt()
            val j1 = floor(max(a.lon, b.lon) / CELL_DEG).toInt()
            for (r in i0..i1) for (c in j0..j1) cells.getOrPut(key(r, c)) { ArrayList(2) }.add(i)
        }
    }

    fun candidates(lat: Double, lon: Double, radiusM: Double): Set<Int> {
        val dLat = radiusM / Geo.M_PER_DEG_LAT
        val dLon = radiusM / (Geo.M_PER_DEG_LAT * max(0.01, cos(lat * Geo.RAD)))
        val out = HashSet<Int>()
        for (r in floor((lat - dLat) / CELL_DEG).toInt()..floor((lat + dLat) / CELL_DEG).toInt()) {
            for (c in floor((lon - dLon) / CELL_DEG).toInt()..floor((lon + dLon) / CELL_DEG).toInt()) {
                cells[key(r, c)]?.let { out.addAll(it) }
            }
        }
        return out
    }

    /**
     * Every pass of the route within [radiusM] of the point, at its closest approach, in route
     * order. Consecutive in-corridor segments form a run; runs closer than [passGapM] along the
     * route merge; runs are formed within [bandM] of the closest approach.
     */
    fun snap(lat: Double, lon: Double, radiusM: Double, passGapM: Double, bandM: Double = 1000.0): List<Pass> {
        val pts = route.points
        val cum = route.cumDistM
        data class Hit(val seg: Int, val alongM: Double, val distM: Double)
        val hits = ArrayList<Hit>()
        for (s in candidates(lat, lon, radiusM)) {
            val (t, d) = Geo.nearestOnSegment(lat, lon, pts[s].lat, pts[s].lon, pts[s + 1].lat, pts[s + 1].lon)
            if (d <= radiusM) hits.add(Hit(s, cum[s] + t * (cum[s + 1] - cum[s]), d))
        }
        if (hits.isEmpty()) return emptyList()
        val limit = min(radiusM, hits.minOf { it.distM } + bandM)
        val inBand = hits.filter { it.distM <= limit }.sortedBy { it.seg }
        val runs = ArrayList<Pass>()
        var prevSeg = -2
        for (h in inBand) {
            if (h.seg != prevSeg + 1) runs.add(Pass(h.alongM, h.distM))
            else if (h.distM < runs.last().distM) runs[runs.size - 1] = Pass(h.alongM, h.distM)
            prevSeg = h.seg
        }
        val passes = ArrayList<Pass>()
        for (r in runs) {
            val last = passes.lastOrNull()
            if (last == null || r.alongM - last.alongM > passGapM) passes.add(r)
            else if (r.distM < last.distM) passes[passes.size - 1] = r
        }
        return passes
    }

    companion object { const val CELL_DEG = 0.01 }
}

/** A stop from the stop data: an id like `osm:node/123` or `osm:way/9#water`, and its position. */
data class StopPoint(val id: String, val lat: Double, val lon: Double)

/** A stop placed on the route: `#pN` on the id for the Nth pass, as route files write it. */
data class Placement(val id: String, val stopId: String, val routeMile: Double, val detourM: Double)

object RouteMatcher {
    const val CORRIDOR_M = 1000.0
    const val PASS_GAP_M = 5 * Geo.M_PER_MILE
    const val MAX_PASSES = 9

    /** Placements for every stop within the corridor, sorted by route mile. */
    fun match(route: RouteLine, stops: Iterable<StopPoint>, corridorM: Double = CORRIDOR_M): List<Placement> {
        val index = SegmentIndex(route)
        val out = ArrayList<Placement>()
        for (s in stops) {
            index.snap(s.lat, s.lon, corridorM, PASS_GAP_M).take(MAX_PASSES).forEachIndexed { k, p ->
                out.add(Placement(
                    id = if (k == 0) s.id else "${s.id}#p${k + 1}",
                    stopId = s.id,
                    routeMile = Math.round(p.alongM / Geo.M_PER_MILE * 100) / 100.0,
                    detourM = Math.round(p.distM).toDouble(),
                ))
            }
        }
        out.sortWith(compareBy<Placement> { it.routeMile }.thenBy { it.id })
        return out
    }

    /**
     * Quarter-degree squares within [corridorM] of the route (sampled every ≤ 1 km), like the
     * website, in the order the route reaches them.
     */
    fun cellsNear(route: RouteLine, corridorM: Double = CORRIDOR_M, deg: Double = 0.25): Set<String> {
        val out = LinkedHashSet<String>()
        fun around(lat: Double, lon: Double) {
            val dLat = corridorM / Geo.M_PER_DEG_LAT
            val dLon = corridorM / (Geo.M_PER_DEG_LAT * max(0.01, cos(lat * Geo.RAD)))
            for (i in floor((lat - dLat) / deg).toLong()..floor((lat + dLat) / deg).toLong())
                for (j in floor((lon - dLon) / deg).toLong()..floor((lon + dLon) / deg).toLong()) out.add("${i}_$j")
        }
        val p = route.points
        around(p[0].lat, p[0].lon)
        for (k in 0 until p.size - 1) {
            val steps = max(1, Math.ceil((route.cumDistM[k + 1] - route.cumDistM[k]) / 1000.0).toInt())
            for (s in 1..steps) {
                val f = s.toDouble() / steps
                around(p[k].lat + (p[k + 1].lat - p[k].lat) * f, p[k].lon + (p[k + 1].lon - p[k].lon) * f)
            }
        }
        return out
    }
}
