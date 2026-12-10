package pietown.core.match

import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** Geodesy helpers matching tools/prep/src/geo.ts (same constants, same projection). */
object Geo {
    const val EARTH_R = 6371008.8
    const val RAD = PI / 180
    const val M_PER_DEG_LAT = EARTH_R * RAD
    const val M_PER_MILE = 1609.344

    fun haversineM(aLat: Double, aLon: Double, bLat: Double, bLon: Double): Double {
        val dLat = (bLat - aLat) * RAD
        val dLon = (bLon - aLon) * RAD
        val s1 = sin(dLat / 2)
        val s2 = sin(dLon / 2)
        val h = s1 * s1 + cos(aLat * RAD) * cos(bLat * RAD) * s2 * s2
        return 2 * EARTH_R * asin(min(1.0, sqrt(h)))
    }

    /** Closest point on segment a→b to p: fraction along the segment and distance in metres. */
    fun nearestOnSegment(pLat: Double, pLon: Double, aLat: Double, aLon: Double, bLat: Double, bLon: Double): Pair<Double, Double> {
        val k = M_PER_DEG_LAT * cos(pLat * RAD)
        val ax = (aLon - pLon) * k
        val ay = (aLat - pLat) * M_PER_DEG_LAT
        val bx = (bLon - pLon) * k
        val by = (bLat - pLat) * M_PER_DEG_LAT
        val dx = bx - ax
        val dy = by - ay
        val len2 = dx * dx + dy * dy
        var t = if (len2 == 0.0) 0.0 else -(ax * dx + ay * dy) / len2
        t = t.coerceIn(0.0, 1.0)
        return t to hypot(ax + t * dx, ay + t * dy)
    }

    /** Quarter-degree map square id, as the server's stop map uses (tools/prep/src/tiles.ts cellOf). */
    fun cellOf(lat: Double, lon: Double, deg: Double = 0.25): String =
        "${floor(lat / deg).toLong()}_${floor(lon / deg).toLong()}"
}
