package pietown.core.hours

import java.time.ZonedDateTime
import pietown.core.io.Json

/**
 * Hours the server worked out for stops whose opening_hours the device can't read (seasons,
 * sunrise, comments…): /tiles/v2/hours/<square>.json, written by server/scripts/hours-spans.ts.
 * `{"start": m, "end": m, "stops": {"osm:node/1": [open, unknown]}}`, each list being minute
 * gaps from the previous boundary (the first from start).
 */
object SquareHours {
    fun parse(text: String): Map<String, HoursIntervals> {
        val root = Json.parse(text) as? Map<*, *> ?: throw IllegalArgumentException("hours file isn't an object")
        val start = (root["start"] as Number).toLong()
        val end = (root["end"] as Number).toLong()
        val stops = root["stops"] as? Map<*, *> ?: throw IllegalArgumentException("hours file has no stops")
        return stops.entries.associate { (k, v) ->
            val pair = v as List<*>
            k as String to HoursIntervals(start, end, spans(start, pair[0] as List<*>), spans(start, pair.getOrNull(1) as? List<*> ?: emptyList<Any>()))
        }
    }

    private fun spans(start: Long, gaps: List<*>): List<MinuteInterval> {
        val out = ArrayList<MinuteInterval>(gaps.size / 2)
        var at = start
        var i = 0
        while (i + 1 < gaps.size) {
            val s = at + (gaps[i] as Number).toLong()
            val e = s + (gaps[i + 1] as Number).toLong()
            if (e > s) out.add(MinuteInterval(s, e))
            at = e
            i += 2
        }
        return out
    }
}

/**
 * Server spans first (for the stops the device can't read), else the device's own parser on the
 * stop's opening_hours. The `hours` argument is the key (POI id); [spans] and [hoursOf] look it up.
 */
class LayeredHoursEvaluator(
    private val spans: (String) -> HoursIntervals?,
    private val hoursOf: (String) -> String?,
    private val simple: HoursEvaluator = SimpleHoursEvaluator(),
) : HoursEvaluator {
    override fun isOpen(hours: String, at: ZonedDateTime): Boolean? =
        spans(hours)?.isOpen(at.toInstant()) ?: hoursOf(hours)?.let { simple.isOpen(it, at) }

    override fun nextChange(hours: String, at: ZonedDateTime): ZonedDateTime? {
        val s = spans(hours)
        if (s != null && s.isOpen(at.toInstant()) != null) return s.nextChange(at.toInstant())?.atZone(at.zone)
        return hoursOf(hours)?.let { simple.nextChange(it, at) }
    }
}
