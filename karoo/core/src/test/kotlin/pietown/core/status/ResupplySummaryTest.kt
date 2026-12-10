package pietown.core.status

import pietown.core.model.RoutePoi
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ResupplySummaryTest {
    private val denver = ZoneId.of("America/Denver")
    private fun poi(id: String, mile: Double, hours: String? = "x") =
        RoutePoi(id = id, name = "Atlantic City Mercantile and Saloon", category = "food", lat = 0.0, lon = 0.0,
            routeMile = mile, detourM = 160.0, tz = denver, hours = hours)
    private val now = ZonedDateTime.of(2027, 6, 20, 10, 0, 0, 0, denver)

    private fun status(p: RoutePoi, state: OpenState, eta: ZonedDateTime, closes: ZonedDateTime? = null, opens: ZonedDateTime? = null) =
        PoiStatus(p, eta.toInstant(), eta, state, closes, opens, Confidence.NONE)

    @Test
    fun wordsALine() {
        val p = poi("a", 112.0)
        val s = status(p, OpenState.OPEN, now.withHour(14).withMinute(5), closes = now.withHour(20))
        val line = ResupplySummary.line(s, currentRouteM = 100 * 1609.344, now = now, imperial = true)
        assertEquals("Atlantic City Mercant…", line.name)
        assertEquals("12 mi", line.distance) // 12 mi + 160 m detour
        assertEquals("14:05", line.eta)
        assertEquals("OPEN", line.stateLabel)
        assertEquals("till 20:00", line.detail)
    }

    @Test
    fun otherDayAndClosed() {
        val p = poi("a", 101.0)
        val eta = now.plusDays(1).withHour(22)
        val s = status(p, OpenState.CLOSED, eta, opens = eta.plusDays(1).withHour(7))
        val line = ResupplySummary.line(s, currentRouteM = 100 * 1609.344, now = now, imperial = false)
        assertEquals("Mon 22:00", line.eta)
        assertEquals("opens Tue 07:00", line.detail)
        assertEquals("1.8 km", line.distance)
    }

    @Test
    fun unknownWithoutHours() {
        val s = status(poi("a", 101.0, hours = null), OpenState.UNKNOWN, now)
        assertEquals("no hours", ResupplySummary.line(s, 0.0, now, true).detail)
        assertEquals("?", ResupplySummary.line(s, 0.0, now, true).stateLabel)
    }

    @Test
    fun nextOpenOnlyWhenDifferent() {
        val a = status(poi("a", 101.0), OpenState.CLOSED, now)
        val b = status(poi("b", 120.0), OpenState.OPEN, now)
        val both = ResupplySummary.category("FOOD", ResupplyOutlook("food", a, b, null), 0.0, now, true)
        assertEquals("CLOSED", both.nearest!!.stateLabel)
        assertEquals("OPEN", both.nextOpen!!.stateLabel)
        val same = ResupplySummary.category("FOOD", ResupplyOutlook("food", b, b, null), 0.0, now, true)
        assertNull(same.nextOpen)
    }
}
