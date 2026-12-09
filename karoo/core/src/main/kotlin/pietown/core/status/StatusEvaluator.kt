package pietown.core.status

import pietown.core.hours.HoursEvaluator
import pietown.core.model.RoutePoi
import java.time.Duration
import java.time.Instant
import java.time.ZonedDateTime

enum class OpenState {
    /** Open at ETA and stays open longer than the tight margin. */
    OPEN,
    /** Open at ETA but closes within the tight margin. */
    TIGHT,
    /** Closed at ETA. */
    CLOSED,
    /** No hours, or hours the evaluator cannot understand. */
    UNKNOWN,
}

/**
 * Predicted state of one POI at the rider's ETA.
 *
 * @property etaLocal [eta] in the POI's own time zone (what the rider sees on the shop door).
 * @property closesAt When open/tight: when it closes (null if not within the evaluator's horizon).
 * @property opensAt When closed: when it next opens (null if not within the evaluator's horizon).
 */
data class PoiStatus(
    val poi: RoutePoi,
    val eta: Instant,
    val etaLocal: ZonedDateTime,
    val state: OpenState,
    val closesAt: ZonedDateTime?,
    val opensAt: ZonedDateTime?,
    val confidence: Confidence,
) {
    val isOpenOrTight: Boolean
        get() = state == OpenState.OPEN || state == OpenState.TIGHT
}

/**
 * Open/closed logic (PLAN §4.3): evaluates a POI's hours at the ETA, in the POI's time zone.
 *
 * Date, weekday and (once the real OSM library lands) seasonal rules all come from
 * converting the ETA Instant to `poi.tz` — never the device's or rider's current zone.
 */
class StatusEvaluator(
    private val hoursEvaluator: HoursEvaluator,
    val tightMargin: Duration = Duration.ofMinutes(30),
    /**
     * What to hand the [hoursEvaluator] as its `hours` argument. Default: the OSM string in
     * `poi.hours` (for [pietown.core.hours.SimpleHoursEvaluator]). For
     * [pietown.core.hours.IntervalHoursEvaluator] pass e.g. `{ it.id }` to use the POI id as key.
     */
    private val hoursKey: (RoutePoi) -> String? = { it.hours },
) {

    fun evaluate(poi: RoutePoi, eta: Instant): PoiStatus {
        val local = eta.atZone(poi.tz)
        val hours = hoursKey(poi)
        if (hours.isNullOrBlank()) return unknown(poi, eta, local)

        val open = hoursEvaluator.isOpen(hours, local) ?: return unknown(poi, eta, local)
        val change = hoursEvaluator.nextChange(hours, local)
        val confidence = ConfidenceModel.confidence(poi.hoursSource, poi.hoursVerifiedAt, local.toLocalDate())

        if (!open) {
            return PoiStatus(poi, eta, local, OpenState.CLOSED, null, change, confidence)
        }
        val tight = change != null && !change.isAfter(local.plus(tightMargin))
        val state = if (tight) OpenState.TIGHT else OpenState.OPEN
        return PoiStatus(poi, eta, local, state, change, null, confidence)
    }

    private fun unknown(poi: RoutePoi, eta: Instant, local: ZonedDateTime): PoiStatus =
        PoiStatus(poi, eta, local, OpenState.UNKNOWN, null, null, Confidence.NONE)
}
