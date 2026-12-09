package pietown.core.model

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** Meters in one statute mile. Route data uses miles (`routeMile`); the engine works in meters. */
const val METERS_PER_MILE = 1609.344

/** Well-known values of [RoutePoi.category]. Categories are plain strings so new ones need no code change. */
object PoiCategory {
    const val FOOD = "food"
    const val WATER = "water"
    const val LODGING = "lodging"
    const val BIKE_SHOP = "bike" // what the prep tool writes
}

/**
 * Where a POI's hours came from (`hoursSource` in the route JSON, PLAN §3.3 / §5.5).
 * Unknown or missing values map to [NONE].
 */
enum class HoursSource(val jsonValue: String) {
    PHONE_CALL("phone_call"),
    TRACKER("tracker"),
    DEVICE("device"),
    COMMUNITY_SHEET("community_sheet"),
    RIDER_REPORT("rider_report"),
    OSM("osm"),
    NONE("none");

    companion object {
        fun fromJson(value: String?): HoursSource {
            if (value == null) return NONE
            for (source in entries) {
                if (source.jsonValue == value) return source
            }
            return NONE
        }
    }
}

/**
 * One resupply point along the route, mirroring a `pois[]` entry of the route JSON (PLAN §6).
 *
 * Plain data class for now: JSON parsing (and validation, e.g. of [tz]) is a later step.
 * `lastStatus` from the draft schema is left out until the v2 backend exists.
 *
 * @property id Stable id, e.g. `osm:node/123456`. May carry a suffix after `#`:
 *   `#water` for a second entry of the same place in another category, or `#p2` for the
 *   second pass of an out-and-back. Use [baseId] to compare physical places.
 * @property routeMile Distance along the route where the POI is reached (miles).
 * @property detourM One-way off-route distance to reach the POI (meters).
 * @property tz Time zone the POI's [hours] are expressed in.
 * @property hours Opening hours in OSM `opening_hours` syntax, or null if unknown.
 */
data class RoutePoi(
    val id: String,
    val name: String,
    val category: String,
    val lat: Double,
    val lon: Double,
    val routeMile: Double,
    val detourM: Double = 0.0,
    val tz: ZoneId,
    val hours: String? = null,
    val hoursSource: HoursSource = HoursSource.NONE,
    val hoursVerifiedAt: LocalDate? = null,
    val notes: String? = null,
) {
    /** [id] without any `#suffix`: the same physical place across categories and passes. */
    val baseId: String
        get() = id.substringBefore('#')

    /** [routeMile] in meters. */
    val routeM: Double
        get() = routeMile * METERS_PER_MILE
}

/** Top level of the route JSON (PLAN §6). */
data class RouteData(
    val routeId: String,
    val version: Int,
    val generatedAt: Instant,
    val timezoneStrategy: String = "per-poi",
    val pois: List<RoutePoi>,
)
