package pietown.core.io

import java.net.URI

/** One route in the server's `/catalog` (PLAN §5b phase 1). */
data class CatalogRoute(
    val id: String,
    val name: String,
    /** The route's `latest.json`. */
    val updateUrl: String,
    val version: Int,
    val bytes: Long,
    val stops: Int,
    val lastStopMile: Int?,
    val raceStart: String?,
    val raceDays: Int?,
    /** Rider who added it (null = added by Pie Town). */
    val addedBy: String? = null,
)

object Catalog {
    /** Where the catalog lives, given any route's update URL on the same server. */
    fun urlFor(updateUrl: String): String = URI(updateUrl).resolve("/catalog").toString()

    fun parse(text: String): List<CatalogRoute> {
        val m = Json.parse(text) as? Map<*, *> ?: throw IllegalArgumentException("catalog: expected an object")
        val list = m["routes"] as? List<*> ?: throw IllegalArgumentException("catalog: no routes")
        return list.mapNotNull { r ->
            val o = r as? Map<*, *> ?: return@mapNotNull null
            val id = o["id"] as? String ?: return@mapNotNull null
            val url = (o["updateUrl"] as? String)?.takeIf { it.startsWith("https://") } ?: return@mapNotNull null
            CatalogRoute(
                id = id,
                name = o["name"] as? String ?: id,
                updateUrl = url,
                version = (o["version"] as? Double)?.toInt() ?: return@mapNotNull null,
                bytes = (o["bytes"] as? Double)?.toLong() ?: 0,
                stops = (o["stops"] as? Double)?.toInt() ?: 0,
                lastStopMile = (o["lastStopMile"] as? Double)?.toInt(),
                raceStart = o["raceStart"] as? String,
                raceDays = (o["raceDays"] as? Double)?.toInt(),
                addedBy = (o["addedBy"] as? String)?.take(60),
            )
        }
    }
}

/** Byte ranges for downloading a file over karoo-ext's phone link (≤ 100 kB per request). */
object Chunks {
    const val SIZE = 90_000L

    fun plan(totalBytes: Long, size: Long = SIZE): List<LongRange> {
        require(totalBytes > 0 && size > 0)
        return (0 until totalBytes step size).map { start -> start until minOf(start + size, totalBytes) }
    }

    /** URL of one range of a versioned route file (server: `?offset=&length=`). */
    fun url(fileUrl: String, range: LongRange): String =
        "$fileUrl?offset=${range.first}&length=${range.last - range.first + 1}"
}
