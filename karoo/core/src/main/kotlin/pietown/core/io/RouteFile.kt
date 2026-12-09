package pietown.core.io

import pietown.core.hours.HoursIntervals
import pietown.core.hours.MinuteInterval
import pietown.core.model.HoursSource
import pietown.core.model.RouteData
import pietown.core.model.RoutePoi
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * A parsed route file (PLAN §6): the POIs plus each POI's precomputed hours, keyed by POI id
 * for [pietown.core.hours.IntervalHoursEvaluator] with `hoursKey = { it.id }`.
 *
 * @property hoursWindow The `hoursWindow` the prep tool expanded, or null if it was run
 *   without `--race-start` (then every POI is Unknown on the device).
 */
class RouteFile(
    val data: RouteData,
    val hours: Map<String, HoursIntervals>,
    val hoursWindow: MinuteInterval?,
    /** Where to check for newer versions: an absolute https URL of the route's `latest.json`, or null. */
    val updateUrl: String? = null,
) {
    companion object {
        /** Parses the route JSON. Throws [JsonException] / [IllegalArgumentException] on bad input. */
        fun parse(text: String): RouteFile {
            val root = Json.parse(text) as? Map<*, *> ?: throw IllegalArgumentException("route file is not a JSON object")
            val window = (root["hoursWindow"] as? List<*>)?.let { pair(it) }
            val hours = HashMap<String, HoursIntervals>()
            val pois = (root["pois"] as? List<*> ?: throw IllegalArgumentException("route file has no pois"))
                .mapIndexed { n, raw ->
                    val o = raw as? Map<*, *> ?: throw IllegalArgumentException("pois[$n] is not an object")
                    val poi = poi(o, n)
                    val open = o["open"] as? List<*>
                    if (window != null && open != null) {
                        hours[poi.id] = HoursIntervals(
                            window.startMinute,
                            window.endMinute,
                            open.mapNotNull { (it as? List<*>)?.let(::pair) },
                            (o["openUnknown"] as? List<*>).orEmpty().mapNotNull { (it as? List<*>)?.let(::pair) },
                        )
                    }
                    poi
                }
            val data = RouteData(
                routeId = root["routeId"] as? String ?: throw IllegalArgumentException("route file has no routeId"),
                version = (root["version"] as? Double)?.toInt() ?: 0,
                generatedAt = (root["generatedAt"] as? String)?.let { Instant.parse(it) } ?: Instant.EPOCH,
                timezoneStrategy = root["timezoneStrategy"] as? String ?: "per-poi",
                pois = pois,
            )
            val updateUrl = (root["updateUrl"] as? String)?.takeIf { it.startsWith("https://") }
            return RouteFile(data, hours, window, updateUrl)
        }

        private fun pair(l: List<*>): MinuteInterval? {
            val a = (l.getOrNull(0) as? Double)?.toLong() ?: return null
            val b = (l.getOrNull(1) as? Double)?.toLong() ?: return null
            return if (b > a) MinuteInterval(a, b) else null
        }

        private fun poi(o: Map<*, *>, n: Int): RoutePoi {
            fun str(k: String) = o[k] as? String
            fun num(k: String) = o[k] as? Double
            val id = str("id") ?: throw IllegalArgumentException("pois[$n] has no id")
            return RoutePoi(
                id = id,
                name = str("name") ?: id,
                category = str("category") ?: throw IllegalArgumentException("$id has no category"),
                lat = num("lat") ?: throw IllegalArgumentException("$id has no lat"),
                lon = num("lon") ?: throw IllegalArgumentException("$id has no lon"),
                routeMile = num("routeMile") ?: throw IllegalArgumentException("$id has no routeMile"),
                detourM = num("detourM") ?: 0.0,
                tz = ZoneId.of(str("tz") ?: throw IllegalArgumentException("$id has no tz")),
                hours = str("hours"),
                hoursSource = HoursSource.fromJson(str("hoursSource")),
                hoursVerifiedAt = str("hoursVerifiedAt")?.let { LocalDate.parse(it) },
                notes = str("notes"),
            )
        }
    }
}
