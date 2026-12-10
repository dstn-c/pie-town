package pietown.core.match

import kotlin.test.Test
import kotlin.test.assertEquals

class FixesTest {
    private val route = RouteLine(listOf(LatLon(40.0, -105.0), LatLon(40.0, -104.9)))
    private val osm = StopBuilder.build(route, TileRecord.parseTile("""[
        ["n",1,40.001,-104.98,{"amenity":"cafe","name":"Cafe"},2,"America/Denver"],
        ["n",2,40.001,-104.95,{"shop":"convenience","name":"Store"},2,"America/Denver"]
    ]"""))

    @Test fun fixesReplaceCloseAndAdd() {
        val fixes = Fixes.parse("""{"stops":[
            {"id":"osm:node/1","name":"Cafe Bob","category":"food","lat":40.001,"lon":-104.98,"tz":"America/Denver",
             "hours":"Mo-Su 07:00-15:00","hoursSource":"phone_call","hoursVerifiedAt":"2026-12-01","notes":null,"closed":false},
            {"id":"osm:node/2","name":"Store","category":"food","lat":40.001,"lon":-104.95,"tz":"America/Denver",
             "hours":null,"hoursSource":null,"hoursVerifiedAt":null,"notes":null,"closed":true},
            {"id":"gpx:creek","name":"Creek","category":"water","lat":40.002,"lon":-104.92,"tz":"America/Denver",
             "hours":null,"hoursSource":null,"hoursVerifiedAt":null,"notes":"Filter","closed":false},
            {"id":"gpx:far","name":"Far","category":"water","lat":41.0,"lon":-104.92,"tz":"America/Denver",
             "hours":null,"hoursSource":null,"hoursVerifiedAt":null,"notes":null,"closed":false}
        ]}""")
        val pois = Fixes.apply(route, osm, fixes)
        assertEquals(listOf("osm:node/1", "gpx:creek"), pois.map { it.id })
        assertEquals("Cafe Bob", pois[0].name)
        assertEquals("Mo-Su 07:00-15:00", pois[0].hours)
        assertEquals("Filter", pois[1].notes)
    }
}
