package pietown.core.status

import pietown.core.eta.EtaEngine
import pietown.core.eta.PaceEstimate
import pietown.core.eta.PaceSource
import pietown.core.hours.SimpleHoursEvaluator
import pietown.core.model.HoursSource
import pietown.core.model.METERS_PER_MILE
import pietown.core.model.PoiCategory
import pietown.core.model.RoutePoi
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

// Pace is fixed at 5 m/s on a flat route: one mile takes 321.9 s (~5.4 min).
class ResupplyPlannerTest {

    private val denver = ZoneId.of("America/Denver")
    private val phoenix = ZoneId.of("America/Phoenix")
    private val edmonton = ZoneId.of("America/Edmonton")

    private val planner = ResupplyPlanner(EtaEngine(), StatusEvaluator(SimpleHoursEvaluator()))
    private val pace = PaceEstimate(5.0, PaceSource.ROLLING, Duration.ofMinutes(45), 5.0)

    private fun poi(
        id: String,
        category: String,
        mile: Double,
        hours: String?,
        tz: ZoneId = denver,
    ) = RoutePoi(
        id = id,
        name = id,
        category = category,
        lat = 0.0,
        lon = 0.0,
        routeMile = mile,
        tz = tz,
        hours = hours,
        hoursSource = HoursSource.OSM,
    )

    private val route = listOf(
        // Listed out of order on purpose; upcoming() sorts by route mile.
        poi("osm:node/3#p2", PoiCategory.FOOD, 60.0, "Mo-Su 06:00-22:00"), // second pass, out-and-back
        poi("osm:node/0", PoiCategory.FOOD, 1.0, "24/7"),                   // already behind the rider
        poi("osm:node/1", PoiCategory.FOOD, 10.0, "Mo-Su 10:00-18:00"),
        poi("osm:node/1#water", PoiCategory.WATER, 10.0, "24/7"),
        poi("osm:node/3", PoiCategory.FOOD, 20.0, "Mo-Su 06:00-22:00"),
        poi("osm:node/4", PoiCategory.FOOD, 40.0, null),
    )

    @Test
    fun upcomingSkipsPassedPoisAndSortsByMile() {
        // Monday 2027-06-14 08:00 MDT, rider at mile 2.
        val now = Instant.parse("2027-06-14T14:00:00Z")
        val statuses = planner.upcoming(route, now, 2.0 * METERS_PER_MILE, pace)
        assertEquals(
            listOf("osm:node/1", "osm:node/1#water", "osm:node/3", "osm:node/4", "osm:node/3#p2"),
            statuses.map { it.poi.id },
        )
        // mile 10: 8 mi ahead -> ~08:43, before the 10:00 opening
        assertEquals(OpenState.CLOSED, statuses[0].state)
        assertEquals(OpenState.OPEN, statuses[1].state)
        assertEquals(OpenState.OPEN, statuses[2].state)
        assertEquals(OpenState.UNKNOWN, statuses[3].state)
        assertEquals(OpenState.OPEN, statuses[4].state)
    }

    @Test
    fun nextOpenAndIfClosedFallback() {
        val now = Instant.parse("2027-06-14T14:00:00Z")
        val statuses = planner.upcoming(route, now, 2.0 * METERS_PER_MILE, pace)

        val food = planner.outlook(statuses, PoiCategory.FOOD)
        assertEquals("osm:node/1", food.nearest?.poi?.id)       // closed at ETA
        assertEquals("osm:node/3", food.nextOpen?.poi?.id)      // "next open food at mile 20"
        // Unknown hours (mile 40) are skipped; the second pass of the same store is a valid fallback.
        assertEquals("osm:node/3#p2", food.ifClosed?.poi?.id)

        assertEquals("osm:node/1#water", planner.nextOpen(statuses, PoiCategory.WATER)?.poi?.id)

        val bike = planner.outlook(statuses, PoiCategory.BIKE_SHOP)
        assertNull(bike.nearest)
        assertNull(bike.nextOpen)
        assertNull(bike.ifClosed)
    }

    @Test
    fun tightCountsAsOpenForNextOpen() {
        // Rider at mile 0 at 19:00 MDT; store at mile 10 closes 20:00, ETA ~19:54.
        val now = Instant.parse("2027-06-15T01:00:00Z")
        val pois = listOf(
            poi("a", PoiCategory.FOOD, 10.0, "Mo-Su 07:00-20:00"),
            poi("b", PoiCategory.FOOD, 30.0, "Mo-Su 07:00-23:00"),
        )
        val statuses = planner.upcoming(pois, now, 0.0, pace)
        assertEquals(OpenState.TIGHT, statuses[0].state)
        val food = planner.outlook(statuses, PoiCategory.FOOD)
        assertEquals("a", food.nextOpen?.poi?.id)
        assertEquals("b", food.ifClosed?.poi?.id)
    }

    @Test
    fun routeCrossingFromDenverIntoPhoenixTime() {
        // 19:00 MDT = 18:00 MST. Same "closes 20:00" hours on both sides of the zone line.
        val now = Instant.parse("2027-06-15T01:00:00Z")
        val pois = listOf(
            poi("colorado", PoiCategory.FOOD, 10.0, "Mo-Su 07:00-20:00", tz = denver),   // ETA 19:54 MDT
            poi("arizona", PoiCategory.FOOD, 20.0, "Mo-Su 07:00-20:00", tz = phoenix),   // ETA 19:47 MST
            poi("arizona2", PoiCategory.FOOD, 30.0, "Mo-Su 07:00-22:00", tz = phoenix),  // ETA 20:41 MST
        )
        val statuses = planner.upcoming(pois, now, 0.0, pace)

        assertEquals(19, statuses[0].etaLocal.hour)
        assertEquals(OpenState.TIGHT, statuses[0].state)

        // Ten miles later, but an hour "earlier" on the clock: still open (would be closed in Denver time).
        assertEquals(phoenix, statuses[1].etaLocal.zone)
        assertEquals(19, statuses[1].etaLocal.hour)
        assertEquals(47, statuses[1].etaLocal.minute)
        assertEquals(OpenState.TIGHT, statuses[1].state)

        assertEquals(20, statuses[2].etaLocal.hour)
        assertEquals(OpenState.OPEN, statuses[2].state)
    }

    @Test
    fun routeCrossingFromAlbertaIntoMontana() {
        // Tour Divide: Banff (America/Edmonton) into Montana (America/Denver), same UTC offset.
        val now = Instant.parse("2027-06-15T01:00:00Z") // 19:00 local on both sides
        val pois = listOf(
            poi("alberta", PoiCategory.FOOD, 10.0, "Mo-Su 07:00-20:00", tz = edmonton),
            poi("montana", PoiCategory.FOOD, 20.0, "Mo-Su 07:00-20:00", tz = denver),
        )
        val statuses = planner.upcoming(pois, now, 0.0, pace)
        assertEquals(OpenState.TIGHT, statuses[0].state)  // ~19:54
        assertEquals(OpenState.CLOSED, statuses[1].state) // ~20:47
        val food = planner.outlook(statuses, PoiCategory.FOOD)
        assertEquals("alberta", food.nextOpen?.poi?.id)
        assertNull(food.ifClosed)
    }
}
