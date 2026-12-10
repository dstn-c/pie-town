package pietown.core.match

import kotlin.test.Test
import kotlin.test.assertEquals

class StopBuilderTest {
    private fun line(p: pietown.core.model.RoutePoi) = listOf(
        p.id, p.category, p.name, "%.2f".format(java.util.Locale.ROOT, p.routeMile), p.detourM.toLong().toString(),
        p.tz.id, p.hours ?: "", p.hoursVerifiedAt?.toString() ?: "", p.notes ?: "",
    ).joinToString("|")

    @Test fun buildsTheSameStopsAsTheWebsite() {
        val route = RouteLine(Polyline.decode(FcFixture.POLYLINE))
        val pois = StopBuilder.build(route, TileRecord.parseTile(FcStopsFixture.RECORDS))
        assertEquals(FcStopsFixture.EXPECTED, pois.map(::line))
    }

    @Test fun mergesDuplicatesAndKeepsTheBetterOne() {
        val route = RouteLine(listOf(LatLon(40.0, -105.0), LatLon(40.0, -104.9)))
        val recs = TileRecord.parseTile("""[
            ["n",1,40.0001,-104.95,{"amenity":"cafe","name":"Café Bob's"},2,"America/Denver"],
            ["w",2,40.0002,-104.9501,{"amenity":"cafe","name":"Cafe Bobs","opening_hours":"Mo-Su 07:00-15:00"},5,"America/Denver"],
            ["n",3,40.0003,-104.94,{"tourism":"camp_site"},1,"America/Denver"],
            ["n",4,40.0003,-104.93,{"tourism":"camp_site","drinking_water":"yes"},2,"America/Denver"]
        ]""")
        val pois = StopBuilder.build(route, recs)
        assertEquals(listOf("osm:way/2", "osm:node/4#lodging", "osm:node/4#water"), pois.map { it.id })
        assertEquals("Mo-Su 07:00-15:00", pois[0].hours)
    }
}
