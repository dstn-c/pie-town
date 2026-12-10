package dev.pietown

import java.time.Instant
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import pietown.core.match.LatLon
import pietown.core.match.Polyline
import pietown.core.match.RouteLine
import pietown.core.match.RouteMatcher
import timber.log.Timber

/**
 * The line of the route the Karoo is navigating (PLAN §5c step 1). Pie Town will match stops
 * against this instead of needing a route file. For now it only records what arrived, so the
 * status screen can show whether the Karoo hands over the full line (including reroutes and
 * routes started after the extension).
 */
object NavigatedLine {
    data class Info(
        val at: Instant,
        val name: String?,
        val points: Int,
        val lineKm: Double,
        val karooKm: Double?,
        val reversed: Boolean,
        val squares: Int,
        val changes: Int,
    )

    private val _info = MutableStateFlow<Info?>(null)
    val info: StateFlow<Info?> = _info.asStateFlow()

    @Volatile var line: RouteLine? = null
        private set
    private var lastEncoded: String? = null
    private var changes = 0

    /** Called with each navigation state; cheap when nothing changed. */
    fun update(encoded: String?, name: String?, reversed: Boolean, karooDistanceM: Double?) {
        if (encoded == lastEncoded) return
        lastEncoded = encoded
        if (encoded.isNullOrEmpty()) {
            line = null
            _info.value = null
            return
        }
        val decoded: RouteLine? = try {
            val pts: List<LatLon> = Polyline.decode(encoded, 5)
            if (pts.size >= 2) RouteLine(if (reversed) pts.reversed() else pts) else null
        } catch (e: IllegalArgumentException) {
            Timber.w(e, "Route line didn't decode")
            null
        }
        line = decoded
        changes++
        _info.value = decoded?.let {
            Info(Instant.now(), name, it.points.size, it.lengthM / 1000, karooDistanceM?.let { d -> d / 1000 },
                reversed, RouteMatcher.cellsNear(it).size, changes)
        }
        Timber.i("Route line: ${decoded?.points?.size ?: 0} points, ${"%.1f".format((decoded?.lengthM ?: 0.0) / 1000)} km, reversed=$reversed")
    }
}
