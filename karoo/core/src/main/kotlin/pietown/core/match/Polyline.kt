package pietown.core.match

/**
 * Google encoded polylines, as the Karoo gives the navigated route
 * (`OnNavigationState.NavigatingRoute.routePolyline`, precision 5).
 */
object Polyline {
    fun decode(encoded: String, precision: Int = 5): List<LatLon> {
        val factor = Math.pow(10.0, precision.toDouble())
        val out = ArrayList<LatLon>(encoded.length / 4)
        var i = 0
        var lat = 0L
        var lon = 0L
        while (i < encoded.length) {
            for (axis in 0..1) {
                var result = 0L
                var shift = 0
                while (true) {
                    require(i < encoded.length) { "polyline ends mid-value" }
                    val b = encoded[i++].code - 63
                    require(b in 0..63) { "bad polyline character" }
                    result = result or ((b and 0x1f).toLong() shl shift)
                    shift += 5
                    if (b < 0x20) break
                }
                val delta = if (result and 1L != 0L) (result shr 1).inv() else result shr 1
                if (axis == 0) lat += delta else lon += delta
            }
            out.add(LatLon(lat / factor, lon / factor))
        }
        return out
    }

    fun encode(points: List<LatLon>, precision: Int = 5): String {
        val factor = Math.pow(10.0, precision.toDouble())
        val sb = StringBuilder()
        var pLat = 0L
        var pLon = 0L
        fun put(v: Long) {
            var x = if (v < 0) (v shl 1).inv() else v shl 1
            while (x >= 0x20) { sb.append(((0x20 or (x and 0x1f).toInt()) + 63).toChar()); x = x shr 5 }
            sb.append((x.toInt() + 63).toChar())
        }
        for (p in points) {
            val la = Math.round(p.lat * factor)
            val lo = Math.round(p.lon * factor)
            put(la - pLat); put(lo - pLon)
            pLat = la; pLon = lo
        }
        return sb.toString()
    }
}

data class LatLon(val lat: Double, val lon: Double)
