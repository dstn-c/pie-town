package dev.pietown

/**
 * Decodes Karoo's `routeElevationPolyline`: (distance m, elevation m) pairs encoded with the
 * Google polyline algorithm at precision 1 (values × 10).
 */
object ElevationPolyline {
    fun decode(encoded: String?): List<Pair<Double, Double>> {
        if (encoded.isNullOrEmpty()) return emptyList()
        val out = ArrayList<Pair<Double, Double>>()
        var i = 0
        var a = 0L
        var b = 0L
        try {
            while (i < encoded.length) {
                val (da, i1) = next(encoded, i)
                val (db, i2) = next(encoded, i1)
                i = i2
                a += da
                b += db
                out.add(a / 10.0 to b / 10.0)
            }
        } catch (e: IndexOutOfBoundsException) {
            // Truncated input: keep what decoded cleanly.
        }
        return out
    }

    private fun next(s: String, start: Int): Pair<Long, Int> {
        var result = 0L
        var shift = 0
        var i = start
        while (true) {
            val c = s[i++].code - 63
            result = result or ((c and 0x1f).toLong() shl shift)
            shift += 5
            if (c < 0x20) break
        }
        val value = if (result and 1L != 0L) (result shr 1).inv() else result shr 1
        return value to i
    }
}
