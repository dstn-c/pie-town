package pietown.core.io

import pietown.core.hours.IntervalHoursEvaluator
import pietown.core.model.HoursSource
import pietown.core.status.OpenState
import pietown.core.status.StatusEvaluator
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue

class RouteFileTest {
    // Window: 2027-06-11T00:00Z .. +2 days. Mercantile open 14:00-02:00Z (08:00-20:00 MDT) on the 11th.
    private val json = """
        {
          "routeId": "test", "version": 3, "generatedAt": "2026-12-09T19:41:26Z",
          "timezoneStrategy": "per-poi",
          "hoursWindow": [30211200, 30214080],
          "pois": [
            {"id": "osm:node/1", "name": "Mercantile \"Merc\"", "category": "food",
             "lat": 42.49, "lon": -108.73, "routeMile": 12.5, "detourM": 120,
             "tz": "America/Denver", "hours": "Mo-Su 08:00-20:00", "hoursSource": "phone_call",
             "hoursVerifiedAt": "2027-05-10", "notes": "Cash é", "lastStatus": null,
             "open": [[30212040, 30212760]], "openUnknown": []},
            {"id": "gpx:creek", "name": "Creek", "category": "water", "lat": 42.5, "lon": -108.7,
             "routeMile": 20, "detourM": 0, "tz": "America/Denver", "hours": null,
             "hoursSource": null, "hoursVerifiedAt": null, "notes": null, "lastStatus": null,
             "open": null, "openUnknown": null}
          ]
        }
    """.trimIndent()

    @Test
    fun parsesPoisAndHours() {
        val f = RouteFile.parse(json)
        assertEquals("test", f.data.routeId)
        assertEquals(3, f.data.version)
        assertEquals(Instant.parse("2026-12-09T19:41:26Z"), f.data.generatedAt)
        assertEquals(2, f.data.pois.size)
        val merc = f.data.pois[0]
        assertEquals("Mercantile \"Merc\"", merc.name)
        assertEquals(ZoneId.of("America/Denver"), merc.tz)
        assertEquals(HoursSource.PHONE_CALL, merc.hoursSource)
        assertEquals(LocalDate.of(2027, 5, 10), merc.hoursVerifiedAt)
        assertEquals("Cash é", merc.notes)
        assertEquals(120.0, merc.detourM)
        assertEquals(setOf("osm:node/1"), f.hours.keys)
        assertNull(f.data.pois[1].hours)
    }

    @Test
    fun hoursEvaluateThroughIntervals() {
        val f = RouteFile.parse(json)
        val eval = StatusEvaluator(IntervalHoursEvaluator(f.hours), hoursKey = { it.id })
        val merc = f.data.pois[0]
        // 2027-06-11 12:00 MDT = 18:00Z → open, closes 20:00 MDT.
        val open = eval.evaluate(merc, Instant.parse("2027-06-11T18:00:00Z"))
        assertEquals(OpenState.OPEN, open.state)
        assertEquals(20, open.closesAt!!.hour)
        // 19:45 MDT → tight.
        assertEquals(OpenState.TIGHT, eval.evaluate(merc, Instant.parse("2027-06-12T01:45:00Z")).state)
        // 21:00 MDT → closed.
        assertEquals(OpenState.CLOSED, eval.evaluate(merc, Instant.parse("2027-06-12T03:00:00Z")).state)
        // Outside the window → unknown.
        assertEquals(OpenState.UNKNOWN, eval.evaluate(merc, Instant.parse("2027-07-30T18:00:00Z")).state)
        // No hours → unknown.
        assertEquals(OpenState.UNKNOWN, eval.evaluate(f.data.pois[1], Instant.parse("2027-06-11T18:00:00Z")).state)
    }

    @Test
    fun rejectsBadInput() {
        assertFailsWith<JsonException> { RouteFile.parse("{\"routeId\": ") }
        assertFailsWith<IllegalArgumentException> { RouteFile.parse("[]") }
        assertFailsWith<IllegalArgumentException> { RouteFile.parse("{\"routeId\":\"x\",\"pois\":[{\"id\":\"a\"}]}") }
    }

    @Test
    fun jsonBasics() {
        assertEquals(listOf(1.0, -2.5, 3e2, true, null, "a\nb"), Json.parse("[1, -2.5, 3e2, true, null, \"a\\nb\"]"))
        assertEquals(mapOf("k" to mapOf<String, Any?>()), Json.parse(" {\"k\": {}} "))
        assertTrue(runCatching { Json.parse("[1,]") }.isFailure)
        assertTrue(runCatching { Json.parse("{} x") }.isFailure)
    }
}
