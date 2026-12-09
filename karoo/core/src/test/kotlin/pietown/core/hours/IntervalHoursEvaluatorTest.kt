package pietown.core.hours

import pietown.core.model.HoursSource
import pietown.core.model.RoutePoi
import pietown.core.status.OpenState
import pietown.core.status.StatusEvaluator
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

// A Denver store open 07:00-21:00 MDT (= 13:00Z-03:00Z next day), expanded by the "prep tool"
// for Mon 2027-06-14 00:00 MDT .. Thu 2027-06-17 00:00 MDT. Tuesday (local) is unknown, e.g. a holiday.
class IntervalHoursEvaluatorTest {

    private val denver = ZoneId.of("America/Denver")

    private fun m(iso: String): Long = HoursIntervals.epochMinute(Instant.parse(iso))
    private fun i(iso: String): Instant = Instant.parse(iso)
    private fun span(from: String, to: String) = MinuteInterval(m(from), m(to))

    private val store = HoursIntervals(
        windowStartMinute = m("2027-06-14T06:00:00Z"),
        windowEndMinute = m("2027-06-17T06:00:00Z"),
        openIntervals = listOf(
            // deliberately out of order
            span("2027-06-16T13:00:00Z", "2027-06-17T03:00:00Z"),
            span("2027-06-14T13:00:00Z", "2027-06-15T03:00:00Z"),
            span("2027-06-15T13:00:00Z", "2027-06-16T03:00:00Z"),
        ),
        unknownIntervals = listOf(span("2027-06-15T06:00:00Z", "2027-06-16T06:00:00Z")),
    )

    @Test
    fun openClosedUnknownAndWindowEdges() {
        assertEquals(true, store.isOpen(i("2027-06-14T15:00:00Z")))
        assertEquals(false, store.isOpen(i("2027-06-14T12:59:00Z")))
        assertEquals(false, store.isOpen(i("2027-06-15T03:00:00Z"))) // close is exclusive
        assertNull(store.isOpen(i("2027-06-15T14:00:00Z")))          // unknown span wins over open
        assertNull(store.isOpen(i("2027-06-14T05:59:00Z")))          // before window
        assertNull(store.isOpen(i("2027-06-17T06:00:00Z")))          // window end is exclusive
    }

    @Test
    fun nextChange() {
        // Open -> its close.
        assertEquals(i("2027-06-15T03:00:00Z"), store.nextChange(i("2027-06-14T15:00:00Z")))
        // Closed, seconds are floored to the minute -> next open.
        assertEquals(i("2027-06-14T13:00:00Z"), store.nextChange(i("2027-06-14T12:59:59Z")))
        // Closed, but an unknown span starts before the next opening -> null.
        assertNull(store.nextChange(i("2027-06-15T03:30:00Z")))
        // Inside the unknown span -> null.
        assertNull(store.nextChange(i("2027-06-15T14:00:00Z")))
        // After the unknown span.
        assertEquals(i("2027-06-16T13:00:00Z"), store.nextChange(i("2027-06-16T10:00:00Z")))
        assertEquals(i("2027-06-17T03:00:00Z"), store.nextChange(i("2027-06-16T20:00:00Z")))
        // Closed with no later opening in the window.
        assertNull(store.nextChange(i("2027-06-17T04:00:00Z")))
    }

    @Test
    fun overlappingAndTouchingIntervalsAreMerged() {
        val hours = HoursIntervals(
            windowStartMinute = 0,
            windowEndMinute = 100,
            openIntervals = listOf(MinuteInterval(0, 10), MinuteInterval(10, 20), MinuteInterval(5, 15)),
        )
        assertEquals(listOf(MinuteInterval(0, 20)), hours.open)
        assertEquals(Instant.ofEpochSecond(20L * 60L), hours.nextChange(Instant.ofEpochSecond(60)))
        // Open until the window end: the close is outside what we know.
        val untilEnd = HoursIntervals(0, 100, listOf(MinuteInterval(50, 100)))
        assertNull(untilEnd.nextChange(Instant.ofEpochSecond(60L * 60L)))
    }

    @Test
    fun evaluatorUsesKeyAndCallersZone() {
        val evaluator = IntervalHoursEvaluator(mapOf("osm:node/9" to store))
        val at = ZonedDateTime.of(2027, 6, 14, 20, 0, 0, 0, denver)
        assertEquals(true, evaluator.isOpen("osm:node/9", at))
        assertEquals(ZonedDateTime.of(2027, 6, 14, 21, 0, 0, 0, denver), evaluator.nextChange("osm:node/9", at))
        assertNull(evaluator.isOpen("osm:node/404", at))
        assertNull(evaluator.nextChange("osm:node/404", at))
    }

    @Test
    fun statusEvaluatorWithIntervalsKeyedByPoiId() {
        val statusEvaluator = StatusEvaluator(
            IntervalHoursEvaluator(mapOf("osm:node/9" to store)),
            hoursKey = { it.id },
        )
        val poi = RoutePoi(
            id = "osm:node/9",
            name = "Mercantile",
            category = "food",
            lat = 0.0,
            lon = 0.0,
            routeMile = 10.0,
            tz = denver,
            hours = null, // no OSM string needed on the device
            hoursSource = HoursSource.PHONE_CALL,
        )
        // 20:40 MDT Monday -> closes 21:00 -> Tight
        val tight = statusEvaluator.evaluate(poi, i("2027-06-15T02:40:00Z"))
        assertEquals(OpenState.TIGHT, tight.state)
        assertEquals(ZonedDateTime.of(2027, 6, 14, 21, 0, 0, 0, denver), tight.closesAt)
        // Tuesday is unknown
        assertEquals(OpenState.UNKNOWN, statusEvaluator.evaluate(poi, i("2027-06-15T16:00:00Z")).state)
        // A POI without intervals
        assertEquals(OpenState.UNKNOWN, statusEvaluator.evaluate(poi.copy(id = "other"), i("2027-06-15T02:40:00Z")).state)
    }
}
