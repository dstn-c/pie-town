package dev.pietown

import android.content.Context
import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.models.DataType
import io.hammerhead.karooext.models.OnNavigationState
import io.hammerhead.karooext.models.UserProfile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import pietown.core.eta.ElevationProfile
import pietown.core.eta.EtaEngine
import pietown.core.eta.PaceSource
import pietown.core.eta.PositionSample
import pietown.core.eta.RouteDistanceTracker
import pietown.core.hours.IntervalHoursEvaluator
import pietown.core.hours.LayeredHoursEvaluator
import pietown.core.match.Geo
import pietown.core.match.Polyline
import pietown.core.model.PoiCategory
import pietown.core.status.CategorySummary
import pietown.core.status.ResupplyPlanner
import pietown.core.status.ResupplySummary
import pietown.core.status.StatusEvaluator
import timber.log.Timber
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/** What the Resupply field shows. */
sealed interface ResupplyUi {
    /** No usable route file on the device. */
    data class NoRouteFile(val reason: String) : ResupplyUi

    /** Route file loaded, but Karoo isn't navigating a route yet. */
    data class NotNavigating(val routeId: String) : ResupplyUi

    data class Ready(
        val food: CategorySummary,
        val water: CategorySummary,
        /** "4.5 mph avg" or "default pace". */
        val pace: String,
        /** Off route: position is held at the last on-route value. */
        val offRoute: Boolean,
        /** The next stops of every category, for the Stops ahead field. */
        val ahead: List<pietown.core.status.AheadLine> = emptyList(),
    ) : ResupplyUi
}

/**
 * Collects Karoo navigation and ride streams, keeps the rider's distance along the route and
 * recent position samples, and every [TICK_MS] recomputes the food and water outlook with
 * the :core planner. Everything runs on the device; no network.
 *
 * Stops come from the route the Karoo is navigating ([NavigatedStops]); a Pie Town route file
 * is the fallback, and then the route loaded on the Karoo must be the one the file was built from.
 * Position = Karoo route distance − DISTANCE_TO_DESTINATION. Off route, the last value is held.
 * Elevation for pace uses Karoo's cumulative ELEVATION_GAIN, which is what the ETA engine's
 * climbing correction needs (gain only; descents aren't credited).
 */
class ResupplyTracker(
    private val context: Context,
    private val karoo: KarooSystemService,
    private val scope: CoroutineScope,
) {
    private val _ui = MutableStateFlow<ResupplyUi>(ResupplyUi.NoRouteFile("Loading…"))
    val ui: StateFlow<ResupplyUi> = _ui.asStateFlow()

    private val engine = EtaEngine()
    private val distance = RouteDistanceTracker()
    private val samples = ArrayDeque<PositionSample>()

    @Volatile private var routeDistanceM: Double? = null
    /**
     * When the Karoo is guiding the rider back to the route (off route, or not at the route yet):
     * where the way back meets the route (m along it) and how long the way back is (m).
     */
    @Volatile private var rejoinAlongM: Double? = null
    @Volatile private var rejoinPathM: Double? = null
    private var rejoinEncoded: String? = null
    @Volatile private var profile: ElevationProfile? = null
    @Volatile private var toGoM: Double? = null
    @Volatile private var onRouteFlag: Boolean? = null
    @Volatile private var speedMps: Double? = null
    @Volatile private var gainM: Double? = null
    @Volatile private var imperial = true

    private val jobs = mutableListOf<Job>()

    fun start() {
        jobs += scope.launch {
            karoo.consumerFlow<OnNavigationState>().collect { onNavigation(it) }
        }
        jobs += scope.launch {
            karoo.streamDataFlow(DataType.Type.DISTANCE_TO_DESTINATION).collect {
                toGoM = it.value(DataType.Field.DISTANCE_TO_DESTINATION)
                // 0 while the Karoo says the rider isn't on the route; absent on older firmware.
                onRouteFlag = it.value(DataType.Field.ON_ROUTE)?.let { v -> v != 0.0 }
            }
        }
        jobs += scope.launch { karoo.streamDataFlow(DataType.Type.SPEED).collect { speedMps = it.value() } }
        jobs += scope.launch { karoo.streamDataFlow(DataType.Type.ELEVATION_GAIN).collect { gainM = it.value() } }
        jobs += scope.launch {
            karoo.consumerFlow<UserProfile>().collect {
                imperial = it.preferredUnit.distance == UserProfile.PreferredUnit.UnitType.IMPERIAL
            }
        }
        jobs += scope.launch {
            RouteStore.state.collect { recompute() }
        }
        jobs += scope.launch {
            NavigatedStops.state.collect { recompute() }
        }
        jobs += scope.launch {
            while (true) {
                RouteStore.refresh(context) // cheap unless the file changed
                if (routeDistanceM == null) {
                    // karoo-ext #81: navigation state is sent on subscribe but not always pushed
                    // when navigation starts later, so ask again while no route is known.
                    withTimeoutOrNull(3_000L) { karoo.consumerFlow<OnNavigationState>().first() }?.let { onNavigation(it) }
                }
                sample()
                recompute()
                delay(TICK_MS)
            }
        }
    }

    private fun onNavigation(nav: OnNavigationState) {
        val route = nav.state as? OnNavigationState.NavigationState.NavigatingRoute
        val newDistance = route?.routeDistance
        NavigatedLine.update(route?.routePolyline, route?.name, route?.reversed ?: false, newDistance)
        onRejoin(route?.rejoinPolyline, route?.rejoinDistance)
        if (newDistance == routeDistanceM && (route == null) == (profile == null)) return
        Timber.i("Navigation: route ${newDistance?.let { "%.1f km".format(it / 1000) } ?: "none"}")
        if (newDistance != routeDistanceM) {
            distance.reset()
            synchronized(samples) { samples.clear() }
        }
        routeDistanceM = newDistance
        profile = route?.let { r ->
            ElevationPolyline.decode(r.routeElevationPolyline)
                .takeIf { it.size >= 2 }
                ?.let { ElevationProfile.fromPairs(it) }
        }
        recompute()
    }

    /** Keeps the way back to the route; cheap when it hasn't changed. */
    private fun onRejoin(encoded: String?, alongM: Double?) {
        if (encoded == rejoinEncoded && alongM == rejoinAlongM) return
        rejoinEncoded = encoded
        rejoinAlongM = if (encoded.isNullOrEmpty()) null else alongM
        rejoinPathM = if (encoded.isNullOrEmpty()) null else try {
            val pts = Polyline.decode(encoded, 5)
            pts.zipWithNext { a, b -> Geo.haversineM(a.lat, a.lon, b.lat, b.lon) }.sum()
        } catch (e: IllegalArgumentException) {
            null
        }
        Timber.i("Rejoin: ${rejoinPathM?.let { "way back %.1f km (Karoo rejoinDistance %.1f km)".format(it / 1000, (rejoinAlongM ?: 0.0) / 1000) } ?: "on route"}")
        recompute()
    }

    fun stop() {
        jobs.forEach { it.cancel() }
        jobs.clear()
    }

    private fun sample() {
        val total = routeDistanceM
        // DISTANCE_TO_DESTINATION includes the way back while the Karoo shows one, so only
        // trust it on the route (RouteGraph does the same).
        val onRoute = total != null && toGoM != null && rejoinPathM == null && onRouteFlag != false
        val along = distance.update(total, toGoM, onRouteWithoutRejoin = onRoute) ?: return
        // Off route the position is held; riding then would look like zero progress and drag pace down.
        if (!onRoute) return
        val s = PositionSample(Instant.now(), along, gainM ?: 0.0, isMoving = (speedMps ?: 0.0) > MOVING_MPS)
        synchronized(samples) {
            samples.addLast(s)
            val cutoff = s.timestamp.minus(KEEP)
            while (samples.isNotEmpty() && samples.first().timestamp.isBefore(cutoff)) samples.removeFirst()
        }
    }

    @Synchronized
    private fun recompute() {
        // Stops for the route the Karoo is navigating (PLAN §5c). The Pie Town route file is the
        // fallback while the Karoo hasn't handed over a route line.
        val navigated = NavigatedStops.state.value
        val pois: List<pietown.core.model.RoutePoi>
        val evaluator: StatusEvaluator
        val label: String
        when {
            navigated is NavigatedStops.State.Ready -> {
                pois = navigated.pois
                val hoursById = pois.associate { it.id to it.hours }
                val spans = navigated.hours
                evaluator = StatusEvaluator(
                    LayeredHoursEvaluator({ spans[it.substringBefore('#')] }, { hoursById[it] }),
                    hoursKey = { it.id },
                )
                label = "Karoo route"
            }
            navigated is NavigatedStops.State.Finding -> {
                _ui.value = ResupplyUi.NoRouteFile("Finding stops… ${navigated.done}/${navigated.total}")
                return
            }
            else -> when (val st = RouteStore.state.value) {
                is RouteState.Missing -> { _ui.value = ResupplyUi.NoRouteFile("No route"); return }
                is RouteState.Failed -> { _ui.value = ResupplyUi.NoRouteFile("Route file error"); return }
                is RouteState.Loaded -> {
                    pois = st.route.data.pois
                    evaluator = StatusEvaluator(IntervalHoursEvaluator(st.route.hours), hoursKey = { it.id })
                    label = st.route.data.routeId
                }
            }
        }
        // Not on the route: count from where the way back meets it, plus the way back itself.
        val total = routeDistanceM
        val toGo = toGoM
        val rejoinAt: Double?
        val extraM: Double
        val wayBack = rejoinPathM ?: rejoinAlongM
        if (wayBack != null && total != null && toGo != null) {
            // The Karoo's distance to go = the way back + the route left from where it joins
            // (seen on the device: rejoinDistance is the way back's length, not a route position).
            rejoinAt = (total - (toGo - wayBack)).coerceIn(0.0, total)
            extraM = wayBack
        } else if (distance.lastDistanceM == null && total != null && toGo != null && toGo > total + 50) {
            // Not at the route yet and no way back given: the extra distance to go is the ride to the start.
            rejoinAt = 0.0
            extraM = toGo - total
        } else {
            rejoinAt = null
            extraM = 0.0
        }
        position = Position(total, toGo, onRouteFlag, rejoinAlongM, rejoinPathM, rejoinAt, extraM)
        val along = rejoinAt ?: distance.lastDistanceM
        if (routeDistanceM == null || along == null) {
            // Navigating, but not on the route yet and no way back from the Karoo.
            _ui.value = if (routeDistanceM != null) ResupplyUi.NoRouteFile("Ride to the route to see stops") else ResupplyUi.NotNavigating(label)
            return
        }
        val now = Instant.now()
        val pace = engine.estimatePace(synchronized(samples) { samples.toList() })
        val planner = ResupplyPlanner(engine, evaluator)
        // Riding the way back first: arrive at the route later, and every stop is that much further.
        val speed = pace.observedSpeedMps ?: pace.flatSpeedMps
        val reachRoute = now.plusSeconds(if (speed > 0) (extraM / speed).toLong() else 0L)
        val statuses = planner.upcoming(pois, reachRoute, along, pace, profile)
        val shown = along - extraM // distances shown = route miles ahead + the way back
        val zone = ZoneId.systemDefault()
        val local = ZonedDateTime.ofInstant(now, zone)
        val units = imperial
        _ui.value = ResupplyUi.Ready(
            food = ResupplySummary.category("FOOD", planner.outlook(statuses, PoiCategory.FOOD), shown, local, units),
            water = ResupplySummary.category("WATER", planner.outlook(statuses, PoiCategory.WATER), shown, local, units),
            pace = if (pace.source == PaceSource.DEFAULT) {
                "default pace"
            } else {
                val v = pace.observedSpeedMps ?: pace.flatSpeedMps
                if (units) "%.1f mph avg".format(v * 2.236936) else "%.1f km/h avg".format(v * 3.6)
            },
            offRoute = toGoM == null || rejoinAt != null,
            ahead = ResupplySummary.ahead(statuses, shown, local, units, max = AHEAD_MAX),
        )
        lastAhead = (_ui.value as ResupplyUi.Ready).ahead
    }

    /** What the Karoo reported and what Pie Town made of it, for the status screen. */
    data class Position(
        val routeM: Double?, val toGoM: Double?, val onRoute: Boolean?,
        val rejoinAlongM: Double?, val rejoinPathM: Double?,
        /** Where Pie Town counts from when not on the route, and the extra distance to get there. */
        val countFromM: Double?, val extraM: Double,
    )

    companion object {
        @Volatile var position: Position? = null
            private set

        /** The latest stops ahead, for the Stops ahead screen. */
        @Volatile var lastAhead: List<pietown.core.status.AheadLine> = emptyList()
            private set

        const val TICK_MS = 15_000L
        /** Enough for the tallest Stops ahead field and the map pins. */
        const val AHEAD_MAX = 20
        const val MOVING_MPS = 1.0
        /** Longer than the ETA engine's 45-minute pace window. */
        val KEEP: Duration = Duration.ofHours(2)
    }
}
