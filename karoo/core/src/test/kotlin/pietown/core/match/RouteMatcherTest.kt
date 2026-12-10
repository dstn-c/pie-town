package pietown.core.match

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class RouteMatcherTest {
    @Test fun polylineRoundTripsAndDecodesGoogleExample() {
        // Google's documented example.
        val pts = Polyline.decode("_p~iF~ps|U_ulLnnqC_mqNvxq`@")
        assertEquals(listOf(LatLon(38.5, -120.2), LatLon(40.7, -120.95), LatLon(43.252, -126.453)), pts)
        assertEquals("_p~iF~ps|U_ulLnnqC_mqNvxq`@", Polyline.encode(pts))
    }

    @Test fun matchesTheSameStopsAsThePrepTool() {
        val route = RouteLine(Polyline.decode(FcFixture.POLYLINE))
        assertTrue(abs(route.lengthM - FcFixture.LENGTH_M) < 0.5, "length ${route.lengthM} vs ${FcFixture.LENGTH_M}")
        val got = RouteMatcher.match(route, FcFixture.STOPS)
            .map { "${it.id},${"%.2f".format(java.util.Locale.ROOT, it.routeMile)},${it.detourM.toLong()}" }.sorted()
        assertEquals(FcFixture.EXPECTED, got)
    }

    @Test fun mapSquaresMatchTheWebsite() {
        val route = RouteLine(Polyline.decode(FcFixture.POLYLINE))
        assertEquals(FcFixture.CELLS, RouteMatcher.cellsNear(route))
    }

    @Test fun outAndBackGivesTwoPasses() {
        val out = (0..100).map { LatLon(40.0, -105.0 + it * 0.001) }
        val route = RouteLine(out + out.reversed().drop(1))
        val got = RouteMatcher.match(route, listOf(StopPoint("osm:node/1", 40.0005, -104.95)))
        assertEquals(listOf("osm:node/1", "osm:node/1#p2"), got.map { it.id })
        assertTrue(got[1].routeMile > got[0].routeMile)
    }

    @Test fun pointAtInterpolates() {
        val route = RouteLine(listOf(LatLon(40.0, -105.0), LatLon(40.0, -104.9), LatLon(40.1, -104.9)))
        val mid = route.pointAt(route.cumDistM[1] / 2)
        assertTrue(abs(mid.lon + 104.95) < 1e-9 && mid.lat == 40.0)
        assertEquals(route.points.last(), route.pointAt(1e9))
        assertEquals(route.points.first(), route.pointAt(-5.0))
    }
}
