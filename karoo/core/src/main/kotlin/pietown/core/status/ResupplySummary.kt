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

/** One stop in the "Stops ahead" list: a place, with every category it serves. */
data class AheadLine(
    /** "FOOD", "FOOD WATER", "LODGING", … in the order food, water, lodging, bike. */
    val kinds: String,
    val name: String,
    val distance: String,
    /** Time until arrival: "25m", "3h 20m". */
    val inTime: String,
    val eta: String,
    val state: OpenState,
    val stateLabel: String,
    val detail: String,
    /** Where it is, for the map layer: id of the main POI (with any #suffix), position, route mile, detour. */
    val poiId: String = "",
    val lat: Double = 0.0,
    val lon: Double = 0.0,
    val routeM: Double = 0.0,
    val detourM: Double = 0.0,
    /** The main POI's category ("food", …) and name before trimming. */
    val category: String = "",
    val fullName: String = "",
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

    private val KIND_ORDER = listOf("food", "water", "lodging", "bike")

    /**
     * The next [max] stops of any category, for planning ahead ("another stop in 3 hours").
     * A place serving several categories at the same pass (e.g. a campground with water) is one
     * line; its state is the food/lodging/bike one when it has one (water alone is often unknown).
     */
    fun ahead(statuses: List<PoiStatus>, currentRouteM: Double, now: ZonedDateTime, imperial: Boolean, max: Int): List<AheadLine> {
        val groups = ArrayList<MutableList<PoiStatus>>()
        for (st in statuses.sortedBy { it.poi.routeMile }) {
            val g = groups.firstOrNull { g ->
                g[0].poi.baseId == st.poi.baseId && Math.abs(g[0].poi.routeMile - st.poi.routeMile) < SAME_PASS_MILES
            }
            if (g != null) g.add(st) else if (groups.size < max) groups.add(mutableListOf(st)) else continue
        }
        return groups.map { g ->
            val main = g.minBy { if (it.poi.category == "water") 1 else 0 }
            val l = line(main, currentRouteM, now, imperial)
            val kinds = g.map { it.poi.category }.distinct().sortedBy { KIND_ORDER.indexOf(it).let { i -> if (i < 0) 99 else i } }
            AheadLine(
                kinds = kinds.joinToString(" ") { it.uppercase(Locale.US) },
                name = l.name,
                distance = l.distance,
                inTime = duration(Duration.between(now.toInstant(), main.eta)),
                eta = l.eta,
                state = l.state,
                stateLabel = l.stateLabel,
                detail = l.detail,
                poiId = main.poi.id,
                lat = main.poi.lat,
                lon = main.poi.lon,
                routeM = main.poi.routeM,
                detourM = main.poi.detourM,
                category = main.poi.category,
                fullName = main.poi.name,
            )
        }
    }

    private const val SAME_PASS_MILES = 1.0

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
