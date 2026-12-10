package pietown.core.eta

import pietown.core.model.RoutePoi
import java.time.Duration
import java.time.Instant
import kotlin.math.roundToLong

/**
 * One position fix from the Karoo.
 *
 * @property distanceAlongRouteM Distance along the loaded route (meters), not odometer distance.
 * @property isMoving The device's moving/stopped flag (auto-pause style).
 */
data class PositionSample(
    val timestamp: Instant,
    val distanceAlongRouteM: Double,
    val elevationM: Double,
    val isMoving: Boolean,
)

/** A stop the rider plans to make (resupply, sleep) at [routeM] meters along the route. */
data class PlannedStop(
    val routeM: Double,
    val duration: Duration,
    val label: String = "",
)

/** Tuning knobs for [EtaEngine]. Defaults are guesses for a loaded Tour Divide rider. */
data class EtaConfig(
    /** How much recent *moving* time the rolling pace looks back over (PLAN §4.2: 30–60 min). */
    val paceWindow: Duration = Duration.ofMinutes(45),
    /** Below this much moving time in the window, use [defaultFlatSpeedMps] instead. */
    val minMovingTimeForPace: Duration = Duration.ofMinutes(10),
    /** Sample pairs further apart than this are ignored (data dropouts, device sleep). */
    val maxSampleGap: Duration = Duration.ofMinutes(2),
    /** Flat-equivalent moving speed used before there is a usable pace (4.0 m/s ≈ 14.4 km/h ≈ 9 mph). */
    val defaultFlatSpeedMps: Double = 4.0,
    /** Vertical meters per hour of climbing (VAM) for the time added per meter of gain. */
    val climbRateMPerHour: Double = 600.0,
    /** Elevation noise threshold (meters) when measuring gain from live samples. */
    val gainNoiseThresholdM: Double = 3.0,
    /** The climbing correction may remove at most (1 - this) of the observed moving time. */
    val minFlatTimeFraction: Double = 0.3,
    /** Sanity clamp for the derived flat speed. */
    val minFlatSpeedMps: Double = 1.0,
    val maxFlatSpeedMps: Double = 15.0,
)

enum class PaceSource {
    /** Derived from the rider's recent moving samples. */
    ROLLING,
    /** Not enough recent moving data; [EtaConfig.defaultFlatSpeedMps] is used. */
    DEFAULT,
}

/**
 * @property flatSpeedMps Speed on flat ground, after removing the time spent climbing.
 * @property observedSpeedMps Plain moving speed over the window (null when [source] is DEFAULT).
 */
data class PaceEstimate(
    val flatSpeedMps: Double,
    val source: PaceSource,
    val movingTime: Duration,
    val observedSpeedMps: Double?,
)

/**
 * Estimates when the rider reaches a point further along the route (PLAN §4.2).
 *
 * Model (deliberately simple, Naismith-style):
 * - Moving time = flat time + climbing time, where flat time = distance / flat speed and
 *   climbing time = elevation gain / [EtaConfig.climbRateMPerHour].
 * - The flat speed is learned from the last [EtaConfig.paceWindow] of *moving* samples by
 *   subtracting that window's climbing time from its moving time, so a slow climb does not
 *   make the whole rest of the route look slow, and climbing is not counted twice.
 * - Descents are not credited; their speed-up is absorbed into the flat speed.
 * - Stopped time is not in the pace at all. Only explicit [PlannedStop]s add stopped time.
 * - No fatigue, night or surface modelling (PLAN §7 open question).
 *
 * The result is an [Instant]. Time zones only matter when hours are evaluated: convert the
 * Instant to the POI's zone there (see `StatusEvaluator`).
 */
class EtaEngine(val config: EtaConfig = EtaConfig()) {

    /** Rolling moving pace from [samples] (any order). Falls back to the default speed if too little data. */
    fun estimatePace(samples: List<PositionSample>): PaceEstimate {
        val sorted = samples.sortedBy { it.timestamp }
        val windowSec = config.paceWindow.seconds.toDouble()
        val maxGapSec = config.maxSampleGap.seconds.toDouble()

        var movingSec = 0.0
        var distanceM = 0.0
        val elevationDeltas = mutableListOf<Double>() // newest first

        var i = sorted.size - 1
        while (i >= 1 && movingSec < windowSec) {
            val a = sorted[i - 1]
            val b = sorted[i]
            i--
            if (!a.isMoving || !b.isMoving) continue
            val dt = Duration.between(a.timestamp, b.timestamp).toMillis() / 1000.0
            if (dt <= 0.0 || dt > maxGapSec) continue
            val dd = b.distanceAlongRouteM - a.distanceAlongRouteM
            if (dd < 0.0) continue // GPS jitter or backtracking: ignore this pair
            movingSec += dt
            distanceM += dd
            elevationDeltas.add(b.elevationM - a.elevationM)
        }

        val movingTime = Duration.ofMillis((movingSec * 1000).roundToLong())
        val minMovingSec = config.minMovingTimeForPace.seconds.toDouble()
        if (movingSec < minMovingSec || distanceM <= 0.0) {
            return PaceEstimate(config.defaultFlatSpeedMps, PaceSource.DEFAULT, movingTime, null)
        }

        elevationDeltas.reverse() // chronological order for the gain filter
        val gainM = gainWithThreshold(elevationDeltas, config.gainNoiseThresholdM)
        val climbSec = gainM / config.climbRateMPerHour * 3600.0
        val flatSec = maxOf(movingSec - climbSec, movingSec * config.minFlatTimeFraction)
        val flatSpeed = (distanceM / flatSec).coerceIn(config.minFlatSpeedMps, config.maxFlatSpeedMps)

        return PaceEstimate(flatSpeed, PaceSource.ROLLING, movingTime, distanceM / movingSec)
    }

    /**
     * Arrival time at [targetRouteM] (plus an optional one-way [detourM] off route).
     *
     * - Remaining climbing comes from [profile]; without a profile the route is treated as flat.
     * - [plannedStops] strictly between the current position and the target add their duration
     *   (a stop exactly at the target is assumed to happen after arrival).
     * - A target at or behind the rider returns [now].
     */
    fun eta(
        now: Instant,
        currentRouteM: Double,
        targetRouteM: Double,
        pace: PaceEstimate,
        profile: ElevationProfile? = null,
        plannedStops: List<PlannedStop> = emptyList(),
        detourM: Double = 0.0,
    ): Instant {
        if (targetRouteM <= currentRouteM) return now

        val flatSec = (targetRouteM - currentRouteM + detourM) / pace.flatSpeedMps
        val gainM = profile?.gainBetween(currentRouteM, targetRouteM) ?: 0.0
        val climbSec = gainM / config.climbRateMPerHour * 3600.0
        var stopSec = 0L
        for (stop in plannedStops) {
            if (stop.routeM > currentRouteM && stop.routeM < targetRouteM) {
                stopSec += stop.duration.seconds
            }
        }
        val travelMillis = ((flatSec + climbSec) * 1000.0).roundToLong()
        return now.plusMillis(travelMillis).plusSeconds(stopSec)
    }

    /** [eta] to a POI, including its off-route detour. */
    fun etaToPoi(
        now: Instant,
        currentRouteM: Double,
        poi: RoutePoi,
        pace: PaceEstimate,
        profile: ElevationProfile? = null,
        plannedStops: List<PlannedStop> = emptyList(),
    ): Instant = eta(now, currentRouteM, poi.routeM, pace, profile, plannedStops, poi.detourM)

    companion object {
        /**
         * Total climb along a chronological list of elevation steps, ignoring wiggles smaller
         * than [thresholdM] (barometric noise). A rise is counted once it reaches the threshold
         * above the lowest point seen since the last counted rise.
         */
        internal fun gainWithThreshold(deltas: List<Double>, thresholdM: Double): Double {
            var current = 0.0
            var reference = 0.0
            var gain = 0.0
            for (delta in deltas) {
                current += delta
                if (current - reference >= thresholdM) {
                    gain += current - reference
                    reference = current
                } else if (current < reference) {
                    reference = current
                }
            }
            return gain
        }
    }
}
