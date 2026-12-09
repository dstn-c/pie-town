package pietown.core.status

import pietown.core.eta.ElevationProfile
import pietown.core.eta.EtaEngine
import pietown.core.eta.PaceEstimate
import pietown.core.eta.PlannedStop
import pietown.core.model.RoutePoi
import java.time.Instant
import kotlin.math.abs

/**
 * What the data fields show for one category (PLAN §4.4): the nearest POI, the next one
 * predicted open, and the fallback if that one turns out closed anyway (PLAN §1
 * "Design for being wrong": "If closed → next food at mile X").
 *
 * @property nearest Next POI of the category regardless of state.
 * @property nextOpen First POI predicted Open or Tight.
 * @property ifClosed First Open/Tight POI after [nextOpen] (a different place or pass).
 */
data class ResupplyOutlook(
    val category: String,
    val nearest: PoiStatus?,
    val nextOpen: PoiStatus?,
    val ifClosed: PoiStatus?,
)

/** Ties the ETA engine and status evaluation together over the route's POIs. */
class ResupplyPlanner(
    private val etaEngine: EtaEngine,
    private val statusEvaluator: StatusEvaluator,
) {

    /** Status of every POI at or ahead of [currentRouteM], sorted by route mile. */
    fun upcoming(
        pois: List<RoutePoi>,
        now: Instant,
        currentRouteM: Double,
        pace: PaceEstimate,
        profile: ElevationProfile? = null,
        plannedStops: List<PlannedStop> = emptyList(),
    ): List<PoiStatus> {
        val ahead = pois.filter { it.routeM >= currentRouteM }.sortedBy { it.routeMile }
        return ahead.map { poi ->
            val eta = etaEngine.etaToPoi(now, currentRouteM, poi, pace, profile, plannedStops)
            statusEvaluator.evaluate(poi, eta)
        }
    }

    /** First status of [category] in [statuses] (route order) predicted Open or Tight; Unknown does not count. */
    fun nextOpen(statuses: List<PoiStatus>, category: String): PoiStatus? =
        statuses.firstOrNull { it.poi.category == category && it.isOpenOrTight }

    /** Nearest / next open / if-closed fallback for [category]; see [ResupplyOutlook]. */
    fun outlook(statuses: List<PoiStatus>, category: String): ResupplyOutlook {
        val inCategory = statuses.filter { it.poi.category == category }
        val nearest = inCategory.firstOrNull()
        val nextOpen = inCategory.firstOrNull { it.isOpenOrTight }
        var ifClosed: PoiStatus? = null
        if (nextOpen != null) {
            ifClosed = inCategory.firstOrNull { candidate ->
                candidate.isOpenOrTight &&
                    candidate.poi.routeMile > nextOpen.poi.routeMile &&
                    !isSamePlaceSamePass(candidate.poi, nextOpen.poi)
            }
        }
        return ResupplyOutlook(category, nearest, nextOpen, ifClosed)
    }

    /**
     * Same physical place reached at (almost) the same route mile, e.g. duplicate entries.
     * A second pass of an out-and-back (`#p2`, many miles later) is a valid fallback.
     */
    private fun isSamePlaceSamePass(a: RoutePoi, b: RoutePoi): Boolean =
        a.baseId == b.baseId && abs(a.routeMile - b.routeMile) < SAME_PASS_MILES

    companion object {
        private const val SAME_PASS_MILES = 1.0
    }
}
