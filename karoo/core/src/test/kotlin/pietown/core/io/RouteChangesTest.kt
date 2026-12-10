package pietown.core.io

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class RouteChangesTest {
    private val v3 = """{"routeId":"r","version":3,"generatedAt":"2026-12-09T23:00:00Z","timezoneStrategy":"per-poi","hoursWindow":[100,200],
        "updateUrl":"https://h/r/latest.json","pois":[
        {"id":"a","routeMile":1,"name":"A","category":"food","lat":1,"lon":2,"tz":"America/Denver","hours":null},
        {"id":"b","routeMile":5,"name":"B","category":"food","lat":1,"lon":2,"tz":"America/Denver","hours":null},
        {"id":"c","routeMile":9,"name":"C \"q\"","category":"water","lat":1,"lon":2,"tz":"America/Denver","hours":null}]}"""

    private val changes = """{"routeId":"r","from":3,"to":5,"generatedAt":"2026-12-10T01:00:00Z","timezoneStrategy":"per-poi","hoursWindow":[100,200],
        "updateUrl":"https://h/r/latest.json","count":3,
        "upsert":[{"id":"b","routeMile":5,"name":"B","category":"food","lat":1,"lon":2,"tz":"America/Denver","hours":"Mo-Su 07:00-19:00","open":[[110,120]],"openUnknown":[]},
                  {"id":"d","routeMile":3,"name":"D","category":"lodging","lat":1,"lon":2,"tz":"America/Denver","hours":null}],
        "remove":["c"]}"""

    @Test
    fun appliesChanges() {
        val c = RouteChanges.parse(changes)
        val text = RouteChanges.apply(v3, c)
        val f = RouteFile.parse(text)
        assertEquals(5, f.data.version)
        assertEquals(listOf("a", "d", "b"), f.data.pois.map { it.id }) // sorted by mile
        assertEquals("Mo-Su 07:00-19:00", f.data.pois[2].hours)
        assertEquals(setOf("b"), f.hours.keys)
        assertEquals("https://h/r/latest.json", f.updateUrl)
        assertTrue(text.contains("\"version\":5,"))
    }

    @Test
    fun refusesWrongBaseOrBadCount() {
        val c = RouteChanges.parse(changes)
        assertFailsWith<IllegalArgumentException> { RouteChanges.apply(v3.replace("\"version\":3", "\"version\":4"), c) }
        assertFailsWith<IllegalArgumentException> { RouteChanges.apply(v3, RouteChanges.parse(changes.replace("\"count\":3", "\"count\":4"))) }
        assertFailsWith<IllegalArgumentException> { RouteChanges.apply(v3.replace("\"routeId\":\"r\"", "\"routeId\":\"x\""), c) }
    }

    @Test
    fun upToDate() {
        assertTrue(RouteChanges.parse("""{"routeId":"r","upToDate":true,"to":5}""").upToDate)
    }

    @Test
    fun jsonWriteRoundTrips() {
        val v = Json.parse("""{"s":"a\"b\\c\n\u0001é","n":[1,-2.5,1.0E-5,30211200],"t":true,"z":null,"o":{}}""")
        assertEquals(v, Json.parse(Json.write(v)))
        assertEquals("""[30211200,1.5]""", Json.write(listOf(30211200.0, 1.5)))
    }
}
