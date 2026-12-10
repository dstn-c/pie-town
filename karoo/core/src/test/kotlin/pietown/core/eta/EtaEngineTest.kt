package pietown.core.eta

import pietown.core.model.RoutePoi
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class EtaEngineTest {

    private val engine = EtaEngine()
    private val t0: Instant = Instant.parse("2027-06-14T14:00:00Z")

    /** Samples every [stepSec] seconds at constant speed and climb rate, starting at [startSec] / [startM]. */
    private fun segment(
        startSec: Long,
        durationSec: Long,
        speedMps: Double,
        moving: Boolean = true,
        startM: Double = 0.0,
        startElevationM: Double = 1000.0,
        climbPerSec: Double = 0.0,
        stepSec: Long = 10,
    ): List<PositionSample> {
        val result = mutableListOf<PositionSample>()
        var s = 0L
        while (s <= durationSec) {
            result.add(
                PositionSample(
                    timestamp = t0.plusSeconds(startSec + s),
                    distanceAlongRouteM = startM + speedMps * s,
                    elevationM = startElevationM + climbPerSec * s,
                    isMoving = moving,
                ),
            )
            s += stepSec
        }
        return result
    }

    private fun flatPace(speedMps: Double) = PaceEstimate(speedMps, PaceSource.ROLLING, Duration.ofMinutes(45), speedMps)

    @Test
    fun steadyRidingGivesRollingPace() {
        val pace = engine.estimatePace(segment(0, 3600, 5.0))
        assertEquals(PaceSource.ROLLING, pace.source)
        assertEquals(5.0, pace.flatSpeedMps, 1e-9)
        assertEquals(5.0, pace.observedSpeedMps!!, 1e-9)
        // Window is 45 min of moving time; an hour of data is cut to that.
        assertEquals(Duration.ofMinutes(45), pace.movingTime)
    }

    @Test
    fun stoppedTimeDoesNotCountTowardsPace() {
        val samples = segment(0, 1200, 5.0) +                                   // 20 min riding to 6000 m
            segment(1210, 1790, 0.0, moving = false, startM = 6000.0) +         // ~30 min stopped
            segment(3010, 1200, 5.0, startM = 6000.0)                           // 20 min riding
        val pace = engine.estimatePace(samples.shuffled()) // order must not matter
        assertEquals(PaceSource.ROLLING, pace.source)
        assertEquals(5.0, pace.flatSpeedMps, 1e-9)
        assertEquals(Duration.ofMinutes(40), pace.movingTime)
    }

    @Test
    fun onlyTheRecentWindowCounts() {
        val slow = segment(0, 3600, 3.0)                                  // 60 min at 3 m/s -> 10800 m
        val fast = segment(3610, 2700, 6.0, startM = 10800.0 + 30.0)      // 45 min at 6 m/s
        val pace = engine.estimatePace(slow + fast)
        assertEquals(6.0, pace.flatSpeedMps, 1e-9)
    }

    @Test
    fun noPaceYetFallsBackToDefault() {
        val empty = engine.estimatePace(emptyList())
        assertEquals(PaceSource.DEFAULT, empty.source)
        assertEquals(engine.config.defaultFlatSpeedMps, empty.flatSpeedMps, 1e-9)
        assertNull(empty.observedSpeedMps)

        // 5 minutes of riding is below the 10 minute minimum.
        assertEquals(PaceSource.DEFAULT, engine.estimatePace(segment(0, 300, 7.0)).source)

        // Samples too far apart (device asleep) are not used either.
        assertEquals(PaceSource.DEFAULT, engine.estimatePace(segment(0, 7200, 5.0, stepSec = 600)).source)

        // Default pace still yields an ETA: 40 km at 4 m/s = 10 000 s.
        val eta = engine.eta(t0, 0.0, 40_000.0, empty)
        assertEquals(t0.plusSeconds(10_000), eta)
    }

    @Test
    fun climbingTimeIsRemovedFromObservedPace() {
        // 45 min, 4500 m, 300 m of climbing. At 600 m/h climbing takes 30 min,
        // leaving 15 min of "flat" time for 4500 m -> 5 m/s flat-equivalent.
        val samples = segment(0, 2700, 4500.0 / 2700.0, climbPerSec = 300.0 / 2700.0)
        val pace = engine.estimatePace(samples)
        assertEquals(PaceSource.ROLLING, pace.source)
        assertEquals(4500.0 / 2700.0, pace.observedSpeedMps!!, 1e-9)
        assertEquals(5.0, pace.flatSpeedMps, 0.05)
    }

    @Test
    fun gainFilterIgnoresSmallNoise() {
        val noisy = listOf(1.0, -1.0, 2.0, -2.0, 1.5, -1.5)
        assertEquals(0.0, EtaEngine.gainWithThreshold(noisy, 3.0), 1e-9)
        // Rises of 2+2 (counted once 4 m above the start), a 1 m dip, then 4 more.
        val climb = listOf(2.0, 2.0, -1.0, 4.0)
        assertEquals(8.0, EtaEngine.gainWithThreshold(climb, 3.0), 1e-9)
        // A final rise below the threshold is not counted.
        assertEquals(0.0, EtaEngine.gainWithThreshold(listOf(2.0), 3.0), 1e-9)
    }

    @Test
    fun remainingClimbAddsTime() {
        val profile = ElevationProfile(
            listOf(ProfilePoint(0.0, 1000.0), ProfilePoint(5000.0, 1600.0), ProfilePoint(10_000.0, 1600.0)),
        )
        // 10 km at 5 m/s = 2000 s, plus 600 m at 600 m/h = 3600 s.
        val eta = engine.eta(t0, 0.0, 10_000.0, flatPace(5.0), profile)
        assertEquals(t0.plusSeconds(5600), eta)
        // Without a profile the route is treated as flat.
        assertEquals(t0.plusSeconds(2000), engine.eta(t0, 0.0, 10_000.0, flatPace(5.0)))
    }

    @Test
    fun profileGainBetweenInterpolatesEnds() {
        val profile = ElevationProfile(
            listOf(ProfilePoint(0.0, 1000.0), ProfilePoint(5000.0, 1600.0), ProfilePoint(10_000.0, 1400.0)),
        )
        assertEquals(1300.0, profile.elevationAt(2500.0), 1e-9)
        assertEquals(300.0, profile.gainBetween(2500.0, 7500.0), 1e-9)
        assertEquals(0.0, profile.gainBetween(6000.0, 9000.0), 1e-9)
        assertEquals(0.0, profile.gainBetween(9000.0, 6000.0), 1e-9)
    }

    @Test
    fun plannedStopsBetweenRiderAndTargetAddTime() {
        val stops = listOf(
            PlannedStop(5000.0, Duration.ofHours(8), "sleep"),
            PlannedStop(10_000.0, Duration.ofHours(1), "at target: after arrival"),
            PlannedStop(-100.0, Duration.ofHours(1), "already passed"),
        )
        val eta = engine.eta(t0, 0.0, 10_000.0, flatPace(5.0), plannedStops = stops)
        assertEquals(t0.plusSeconds(2000L + 8L * 3600L), eta)
    }

    @Test
    fun detourAndTargetsBehind() {
        val poi = RoutePoi(
            id = "osm:node/1",
            name = "Store",
            category = "food",
            lat = 0.0,
            lon = 0.0,
            routeMile = 10_000.0 / 1609.344,
            detourM = 500.0,
            tz = ZoneId.of("America/Denver"),
        )
        assertEquals(t0.plusSeconds(2100), engine.etaToPoi(t0, 0.0, poi, flatPace(5.0)))
        assertEquals(t0, engine.eta(t0, 20_000.0, 10_000.0, flatPace(5.0)))
    }
}
