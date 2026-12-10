package pietown.core.status

import pietown.core.model.METERS_PER_MILE
import java.time.Duration
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

/** One line of the Resupply field, already worded; the view only lays it out and colors it. */
data class SummaryLine(
    /** POI name, trimmed to [ResupplySummary.MAX_NAME]. */
    val name: String,
    /** "12.4 mi" / "20 km". */
    val distance: String,
    /** Arrival in the POI's time zone, e.g. "14:05" or "Tue 07:30" if not today. */
    val eta: String,
    val state: OpenState,
    /** "OPEN", "TIGHT", "CLOSED", "?" */
    val stateLabel: String,
    /** "till 20:00", "opens 07:00", "no hours", or "" */
    val detail: String,
)

/** What the field shows for one category. */
data class CategorySummary(
    val label: String,
    /** Nearest POI of the category, or null if none is left on the route. */
    val nearest: SummaryLine?,
    /** Next predicted-open POI, when it isn't [nearest]; null otherwise. */
    val nextOpen: SummaryLine?,
)

/** Turns [ResupplyOutlook]s into display text (PLAN §4.4). Pure, so it is unit-tested on the JVM. */
object ResupplySummary {
    const val MAX_NAME = 22

    private val HM = DateTimeFormatter.ofPattern("HH:mm", Locale.US)
    private val DAY_HM = DateTimeFormatter.ofPattern("EEE HH:mm", Locale.US)

    fun category(
        label: String,
        outlook: ResupplyOutlook,
        currentRouteM: Double,
        now: ZonedDateTime,
        imperial: Boolean,
    ): CategorySummary {
        val nearest = outlook.nearest?.let { line(it, currentRouteM, now, imperial) }
        val next = outlook.nextOpen
            ?.takeIf { it.poi.id != outlook.nearest?.poi?.id }
            ?.let { line(it, currentRouteM, now, imperial) }
        return CategorySummary(label, nearest, next)
    }

    fun line(s: PoiStatus, currentRouteM: Double, now: ZonedDateTime, imperial: Boolean): SummaryLine {
        val aheadM = (s.poi.routeM - currentRouteM).coerceAtLeast(0.0) + s.poi.detourM
        return SummaryLine(
            name = trimName(s.poi.name),
            distance = distance(aheadM, imperial),
            eta = time(s.etaLocal, now),
            state = s.state,
            stateLabel = when (s.state) {
                OpenState.OPEN -> "OPEN"
                OpenState.TIGHT -> "TIGHT"
                OpenState.CLOSED -> "CLOSED"
                OpenState.UNKNOWN -> "?"
            },
            detail = when (s.state) {
                OpenState.OPEN, OpenState.TIGHT -> s.closesAt?.let { "till ${time(it, s.etaLocal)}" } ?: ""
                OpenState.CLOSED -> s.opensAt?.let { "opens ${time(it, s.etaLocal)}" } ?: ""
                OpenState.UNKNOWN -> if (s.poi.hours == null) "no hours" else ""
            },
        )
    }

    fun distance(m: Double, imperial: Boolean): String {
        val v = if (imperial) m / METERS_PER_MILE else m / 1000.0
        val unit = if (imperial) "mi" else "km"
        return if (v < 10) String.format(Locale.US, "%.1f %s", v, unit) else "${v.roundToInt()} $unit"
    }

    /** "HH:mm" when [t] falls on the same local date as [ref] (in [t]'s zone), else "EEE HH:mm". */
    fun time(t: ZonedDateTime, ref: ZonedDateTime): String {
        val sameDay = t.toLocalDate() == ref.withZoneSameInstant(t.zone).toLocalDate()
        return if (sameDay) t.format(HM) else t.format(DAY_HM)
    }

    fun trimName(name: String): String =
        if (name.length <= MAX_NAME) name else name.take(MAX_NAME - 1).trimEnd() + "…"

    /** "in 3h 20m" style, for the status screen. */
    fun duration(d: Duration): String {
        val m = d.toMinutes().coerceAtLeast(0)
        return if (m < 60) "${m}m" else "${m / 60}h ${m % 60}m"
    }
}
