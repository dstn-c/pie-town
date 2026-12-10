package pietown.core.match

import java.text.Normalizer
import java.time.LocalDate
import java.time.ZoneId
import pietown.core.io.Json
import pietown.core.model.HoursSource
import pietown.core.model.RoutePoi

/**
 * One stop from the website's stop map (`/tiles/v2/<square>.json`, format 2):
 * `[type, id, lat, lon, tags, tagCount, tz]`, type n/w/r.
 */
data class TileRecord(
    val type: Char,
    val id: Long,
    val lat: Double,
    val lon: Double,
    val tags: Map<String, String>,
    val tagCount: Int,
    val tz: String,
) {
    val osmKey: String get() = "${TYPES[type] ?: error("bad record type $type")}/$id"

    companion object {
        private val TYPES = mapOf('n' to "node", 'w' to "way", 'r' to "relation")

        /** Parses one square's file. */
        fun parseTile(text: String): List<TileRecord> {
            val rows = Json.parse(text) as? List<*> ?: throw IllegalArgumentException("stop square isn't a list")
            return rows.map { row ->
                val r = row as? List<*> ?: throw IllegalArgumentException("bad stop record")
                @Suppress("UNCHECKED_CAST")
                val tags = (r[4] as? Map<String, Any?> ?: emptyMap()).mapValues { it.value.toString() }
                TileRecord(
                    type = (r[0] as String).single(),
                    id = (r[1] as Number).toLong(),
                    lat = (r[2] as Number).toDouble(),
                    lon = (r[3] as Number).toDouble(),
                    tags = tags,
                    tagCount = (r[5] as Number).toInt(),
                    tz = r[6] as String,
                )
            }
        }
    }
}

/** OSM tags → resupply categories; same rules as tools/prep/src/classify.ts. */
object Classify {
    data class Classified(val category: String, val defaultName: String, val note: String?)

    private val FOOD_AMENITY = mapOf("restaurant" to "Restaurant", "cafe" to "Cafe", "fast_food" to "Fast food")
    private val FOOD_SHOP = mapOf("convenience" to "Convenience store", "supermarket" to "Supermarket", "general" to "General store")
    private val LODGING = mapOf("hotel" to "Hotel", "motel" to "Motel", "guest_house" to "Guest house", "hostel" to "Hostel", "camp_site" to "Campground")
    private val CAMPGROUND_SIGNS = listOf("name", "operator", "fee", "reservation", "toilets", "drinking_water", "phone",
        "contact:phone", "website", "contact:website", "capacity", "opening_hours")

    fun isEstablishedCampground(tags: Map<String, String>) = CAMPGROUND_SIGNS.any { tags[it] != null && tags[it] != "no" }

    fun classify(tags: Map<String, String>): List<Classified> {
        val out = ArrayList<Classified>()
        fun add(c: Classified) { if (out.none { it.category == c.category }) out.add(c) }
        val amenity = tags["amenity"]; val shop = tags["shop"]; val tourism = tags["tourism"]; val natural = tags["natural"]
        FOOD_AMENITY[amenity]?.let { add(Classified("food", it, null)) }
        FOOD_SHOP[shop]?.let { add(Classified("food", it, null)) }
        if (amenity == "fuel" && (FOOD_SHOP[shop] != null || tags["fuel:shop"] == "yes" || tags["convenience"] == "yes")) {
            add(Classified("food", "Gas station store", null))
        }
        if (amenity == "drinking_water" || amenity == "water_point") add(Classified("water", "Drinking water", null))
        if (natural == "spring" && tags["drinking_water"] != "no") add(Classified("water", "Spring", "Spring: treat before drinking"))
        if (tourism == "camp_site" && tags["drinking_water"] == "yes") add(Classified("water", "Campground", "Campground water"))
        if (tourism != null && LODGING[tourism] != null && (tourism != "camp_site" || isEstablishedCampground(tags))) {
            add(Classified("lodging", LODGING.getValue(tourism), null))
        }
        if (shop == "bicycle") add(Classified("bike", "Bike shop", null))
        return out
    }
}

/**
 * Turns stop-map records near a route into route POIs: the same steps as the website
 * (tools/prep/src/browser.ts matchGpx → build.ts buildRouteData), so a route gives the same
 * stops on the Karoo as when it's added on the website (before riders' fixes).
 */
object StopBuilder {
    const val DEDUPE_RADIUS_M = 50.0
    private val ISO_DATE = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    private class Candidate(
        var osmKey: String,
        var multi: Boolean,
        var cls: Classify.Classified,
        var lat: Double,
        var lon: Double,
        var tags: Map<String, String>,
        var tagCount: Int,
        var tz: String,
        var notes: List<String>,
    ) {
        val score: Int get() = (if (tags["opening_hours"] != null) 1000 else 0) + (if (tags["name"] != null) 100 else 0) + tagCount
    }

    private val MARKS = Regex("[\\u0300-\\u036f]")
    private val POSSESSIVE = Regex("['’]s\\b")
    private val NON_ALNUM = Regex("[^a-z0-9]+")

    fun normalizeName(s: String?): String =
        Normalizer.normalize(s ?: "", Normalizer.Form.NFKD)
            .replace(MARKS, "")
            .lowercase()
            .replace(POSSESSIVE, "s")
            .replace("&", " and ")
            .replace(NON_ALNUM, " ")
            .trim()

    fun build(route: RouteLine, records: Iterable<TileRecord>, corridorM: Double = RouteMatcher.CORRIDOR_M): List<RoutePoi> {
        val index = SegmentIndex(route)
        // Elements near the route, one per OSM element, in the website's order.
        val byKey = HashMap<String, TileRecord>()
        for (r in records) if (index.snap(r.lat, r.lon, corridorM, 0.0).isNotEmpty()) byKey[r.osmKey] = r
        val elements = byKey.values.sortedWith { a, b -> if (a.osmKey.replace("/", "") < b.osmKey.replace("/", "")) -1 else 1 }

        val candidates = ArrayList<Candidate>()
        for (r in elements) {
            val classes = Classify.classify(r.tags)
            for (cls in classes) {
                candidates.add(Candidate(r.osmKey, classes.size > 1, cls, r.lat, r.lon, r.tags,
                    maxOf(r.tagCount, r.tags.size), r.tz, listOfNotNull(cls.note)))
            }
        }

        // Merge same-category candidates within 50 m that share a normalized name.
        val kept = ArrayList<Candidate>()
        val dLat = DEDUPE_RADIUS_M / 111_000
        for (c in candidates) {
            val name = normalizeName(c.tags["name"])
            val dup = kept.find {
                it.cls.category == c.cls.category && Math.abs(it.lat - c.lat) < dLat &&
                    normalizeName(it.tags["name"]) == name && Geo.haversineM(it.lat, it.lon, c.lat, c.lon) <= DEDUPE_RADIUS_M
            }
            if (dup == null) { kept.add(c); continue }
            val notes = LinkedHashSet(dup.notes + c.notes).toList()
            if (c.score > dup.score) {
                dup.osmKey = c.osmKey; dup.multi = c.multi; dup.cls = c.cls; dup.lat = c.lat; dup.lon = c.lon
                dup.tags = c.tags; dup.tagCount = c.tagCount; dup.tz = c.tz
            }
            dup.notes = notes
        }

        val pois = ArrayList<RoutePoi>()
        for (c in kept) {
            val passes = index.snap(c.lat, c.lon, corridorM, RouteMatcher.PASS_GAP_M)
            if (passes.isEmpty()) continue
            val tags = c.tags
            val hours = tags["opening_hours"]?.trim()?.ifEmpty { null }
            val checkDate = tags["check_date:opening_hours"] ?: tags["check_date"]
            val base = "osm:${c.osmKey}${if (c.multi) "#${c.cls.category}" else ""}"
            passes.take(RouteMatcher.MAX_PASSES).forEachIndexed { k, p ->
                pois.add(RoutePoi(
                    id = if (k == 0) base else "$base#p${k + 1}",
                    name = tags["name"] ?: tags["brand"] ?: c.cls.defaultName,
                    category = c.cls.category,
                    lat = c.lat,
                    lon = c.lon,
                    routeMile = Math.round(p.alongM / Geo.M_PER_MILE * 100) / 100.0,
                    detourM = Math.round(p.distM).toDouble(),
                    tz = ZoneId.of(c.tz),
                    hours = hours,
                    hoursSource = if (hours != null) HoursSource.OSM else HoursSource.NONE,
                    hoursVerifiedAt = if (hours != null && checkDate != null && ISO_DATE.matches(checkDate)) LocalDate.parse(checkDate) else null,
                    notes = c.notes.takeIf { it.isNotEmpty() }?.joinToString("; "),
                ))
            }
        }
        pois.sortWith(compareBy<RoutePoi> { it.routeMile }.thenBy { it.id })
        return pois
    }
}
