package pietown.core.hours

import java.time.Instant
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class SquareHoursTest {
    // Window from minute 1000 to 5000: open 1060–1120 and 2500–2600, unknown 3000–3100.
    private val text = """{"start":1000,"end":5000,"stops":{"osm:node/1":[[60,60,1380,100],[2000,100]]}}"""
    private val utc = ZoneId.of("UTC")
    private fun at(minute: Long) = Instant.ofEpochSecond(minute * 60).atZone(utc)

    @Test fun decodesGaps() {
        val h = SquareHours.parse(text).getValue("osm:node/1")
        assertEquals(listOf(MinuteInterval(1060, 1120), MinuteInterval(2500, 2600)), h.open)
        assertEquals(listOf(MinuteInterval(3000, 3100)), h.unknown)
    }

    @Test fun layeredUsesSpansThenTheDeviceParser() {
        val spans = SquareHours.parse(text)
        val ev = LayeredHoursEvaluator({ spans[it.substringBefore('#')] }, { if (it == "osm:node/2") "24/7" else null })
        assertEquals(true, ev.isOpen("osm:node/1#water", at(1070)))
        assertEquals(false, ev.isOpen("osm:node/1", at(1200)))
        assertEquals(at(2500), ev.nextChange("osm:node/1", at(1200)))
        assertNull(ev.isOpen("osm:node/1", at(3050)), "unknown span, no readable hours")
        assertEquals(true, ev.isOpen("osm:node/2", at(1200)))
        assertNull(ev.isOpen("osm:node/3", at(1200)))
    }
}
