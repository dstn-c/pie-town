package pietown.core.eta

/** One point of the route's elevation profile. */
data class ProfilePoint(val distanceM: Double, val elevationM: Double)

/**
 * Elevation along the route (e.g. from the Karoo navigation elevation polyline or the prep tool).
 * Assumes the profile is already reasonably smooth, so gain is a plain sum of rises.
 */
class ElevationProfile(points: List<ProfilePoint>) {

    private val points: List<ProfilePoint> = points.sortedBy { it.distanceM }

    /** Elevation at [distanceM], linearly interpolated and clamped to the profile's ends. */
    fun elevationAt(distanceM: Double): Double {
        if (points.isEmpty()) return 0.0
        if (distanceM <= points.first().distanceM) return points.first().elevationM
        if (distanceM >= points.last().distanceM) return points.last().elevationM
        for (i in 1 until points.size) {
            val b = points[i]
            if (distanceM <= b.distanceM) {
                val a = points[i - 1]
                val span = b.distanceM - a.distanceM
                if (span <= 0.0) return b.elevationM
                val t = (distanceM - a.distanceM) / span
                return a.elevationM + t * (b.elevationM - a.elevationM)
            }
        }
        return points.last().elevationM
    }

    /** Total climbing (meters, rises only) between [fromM] and [toM] along the route. */
    fun gainBetween(fromM: Double, toM: Double): Double {
        if (points.isEmpty() || toM <= fromM) return 0.0
        var gain = 0.0
        var previous = elevationAt(fromM)
        for (point in points) {
            if (point.distanceM <= fromM) continue
            if (point.distanceM >= toM) break
            if (point.elevationM > previous) gain += point.elevationM - previous
            previous = point.elevationM
        }
        val end = elevationAt(toM)
        if (end > previous) gain += end - previous
        return gain
    }
}
