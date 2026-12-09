package pietown.core.eta

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class RouteDistanceTrackerTest {

    @Test
    fun onRouteUsesRouteDistanceMinusDistanceToDestination() {
        val tracker = RouteDistanceTracker()
        assertNull(tracker.update(100_000.0, 60_000.0, onRouteWithoutRejoin = false))
        assertEquals(40_000.0, tracker.update(100_000.0, 60_000.0, onRouteWithoutRejoin = true))
    }

    @Test
    fun offRouteOrMissingValuesHoldTheLastValue() {
        val tracker = RouteDistanceTracker()
        tracker.update(100_000.0, 60_000.0, onRouteWithoutRejoin = true)
        assertEquals(40_000.0, tracker.update(100_000.0, 30_000.0, onRouteWithoutRejoin = false))
        assertEquals(40_000.0, tracker.update(null, 30_000.0, onRouteWithoutRejoin = true))
        assertEquals(40_000.0, tracker.update(100_000.0, null, onRouteWithoutRejoin = true))
        tracker.reset()
        assertNull(tracker.lastDistanceM)
    }

    @Test
    fun clampsToTheRoute() {
        val tracker = RouteDistanceTracker()
        assertEquals(0.0, tracker.update(100_000.0, 120_000.0, onRouteWithoutRejoin = true))
        assertEquals(100_000.0, tracker.update(100_000.0, -5.0, onRouteWithoutRejoin = true))
    }

    @Test
    fun elevationProfileFromPolylinePairs() {
        val profile = ElevationProfile.fromPairs(listOf(0.0 to 1000.0, 5000.0 to 1600.0, 10_000.0 to 1600.0))
        assertEquals(600.0, profile.gainBetween(0.0, 10_000.0), 1e-9)
        assertEquals(1300.0, profile.elevationAt(2500.0), 1e-9)
    }
}
