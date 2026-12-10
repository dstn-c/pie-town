package pietown.core.match

import java.time.LocalDate
import java.time.ZoneId
import pietown.core.io.Json
import pietown.core.model.HoursSource
import pietown.core.model.RoutePoi

/** A stop as people last left it on the website (GET /fixes): replaces the OSM version. */
data class StopFix(
    val id: String,
    val name: String,
    val category: String,
    val lat: Double,
    val lon: Double,
    val tz: String,
    val hours: String?,
    val hoursSource: String?,
    val hoursVerifiedAt: String?,
    val notes: String?,
    val closed: Boolean,
)

/** Riders' fixes on top of the stops built from the stop map (PLAN §5c step 2). */
object Fixes {
    fun parse(text: String): List<StopFix> {
        val root = Json.parse(text) as? Map<*, *> ?: throw IllegalArgumentException("fixes aren't an object")
        val list = root["stops"] as? List<*> ?: throw IllegalArgumentException("fixes have no stops")
        return list.map { item ->
            val m = item as? Map<*, *> ?: throw IllegalArgumentException("bad fix")
            fun str(k: String) = m[k] as? String
            StopFix(
                id = str("id") ?: throw IllegalArgumentException("fix without id"),
                name = str("name") ?: "",
                category = str("category") ?: "",
                lat = (m["lat"] as Number).toDouble(),
                lon = (m["lon"] as Number).toDouble(),
                tz = str("tz") ?: "UTC",
                hours = str("hours"),
                hoursSource = str("hoursSource"),
                hoursVerifiedAt = str("hoursVerifiedAt"),
                notes = str("notes"),
                closed = m["closed"] == true,
            )
        }
    }

    /**
     * Replaces every POI of a fixed stop (all passes) with the fixed version, placed on the
     * route again (it may have moved); closed stops are dropped; stops only on the website
     * (not in OpenStreetMap) are added when they're within the corridor.
     */
    fun apply(route: RouteLine, pois: List<RoutePoi>, fixes: List<StopFix>, corridorM: Double = RouteMatcher.CORRIDOR_M): List<RoutePoi> {
        if (fixes.isEmpty()) return pois
        val byId = fixes.associateBy { it.id }
        val out = pois.filter { it.id.replace(PASS, "") !in byId }.toMutableList()
        val index = SegmentIndex(route)
        for (f in fixes) {
            if (f.closed || f.category !in CATEGORIES) continue
            val zone = try { ZoneId.of(f.tz) } catch (e: Exception) { continue }
            index.snap(f.lat, f.lon, corridorM, RouteMatcher.PASS_GAP_M).take(RouteMatcher.MAX_PASSES).forEachIndexed { k, p ->
                out.add(RoutePoi(
                    id = if (k == 0) f.id else "${f.id}#p${k + 1}",
                    name = f.name.ifEmpty { f.id },
                    category = f.category,
                    lat = f.lat,
                    lon = f.lon,
                    routeMile = Math.round(p.alongM / Geo.M_PER_MILE * 100) / 100.0,
                    detourM = Math.round(p.distM).toDouble(),
                    tz = zone,
                    hours = f.hours,
                    hoursSource = HoursSource.fromJson(f.hoursSource),
                    hoursVerifiedAt = f.hoursVerifiedAt?.let { runCatching { LocalDate.parse(it) }.getOrNull() },
                    notes = f.notes,
                ))
            }
        }
        out.sortWith(compareBy<RoutePoi> { it.routeMile }.thenBy { it.id })
        return out
    }

    private val PASS = Regex("#p\\d+$")
    private val CATEGORIES = setOf("food", "water", "lodging", "bike")
}
