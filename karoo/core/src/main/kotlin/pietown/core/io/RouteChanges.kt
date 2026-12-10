package pietown.core.io

/**
 * A change set from the server's `/<routeId>/changes?since=N` (server/src/changes.ts):
 * the POI entries added or changed after version [from], the ids removed, and the header
 * of version [to]. Applying it to version [from] gives version [to].
 */
class RouteChanges(
    val routeId: String,
    val from: Int,
    val to: Int,
    val generatedAt: String,
    val hoursWindow: List<Any?>?,
    val updateUrl: String?,
    val timezoneStrategy: String,
    /** POIs in version [to], to check the merged result. */
    val count: Int,
    val upsert: List<Map<*, *>>,
    val remove: List<String>,
) {
    val upToDate: Boolean get() = from >= to

    companion object {
        fun parse(text: String): RouteChanges {
            val m = Json.parse(text) as? Map<*, *> ?: throw IllegalArgumentException("changes: expected an object")
            val routeId = m["routeId"] as? String ?: throw IllegalArgumentException("changes: no routeId")
            if (m["upToDate"] == true) {
                val to = (m["to"] as? Double)?.toInt() ?: 0
                return RouteChanges(routeId, to, to, "", null, null, "per-poi", 0, emptyList(), emptyList())
            }
            fun int(k: String) = (m[k] as? Double)?.takeIf { it == Math.floor(it) }?.toInt()
                ?: throw IllegalArgumentException("changes: bad $k")
            val upsert = (m["upsert"] as? List<*> ?: throw IllegalArgumentException("changes: no upsert"))
                .map { it as? Map<*, *> ?: throw IllegalArgumentException("changes: upsert entry is not an object") }
            for (e in upsert) if (e["id"] !is String) throw IllegalArgumentException("changes: upsert entry without id")
            val remove = (m["remove"] as? List<*> ?: throw IllegalArgumentException("changes: no remove"))
                .map { it as? String ?: throw IllegalArgumentException("changes: remove id is not a string") }
            return RouteChanges(
                routeId = routeId,
                from = int("from"),
                to = int("to"),
                generatedAt = m["generatedAt"] as? String ?: throw IllegalArgumentException("changes: no generatedAt"),
                hoursWindow = m["hoursWindow"] as? List<Any?>,
                updateUrl = (m["updateUrl"] as? String)?.takeIf { it.isNotEmpty() },
                timezoneStrategy = m["timezoneStrategy"] as? String ?: "per-poi",
                count = int("count"),
                upsert = upsert,
                remove = remove,
            )
        }

        /**
         * Applies [changes] to the route file text of version `changes.from` and returns the
         * text of version `changes.to`. Throws [IllegalArgumentException] if the file isn't the
         * version the changes start from, or the result doesn't check out (count, parse).
         */
        fun apply(currentText: String, changes: RouteChanges): String {
            val root = Json.parse(currentText) as? Map<*, *> ?: throw IllegalArgumentException("route file is not an object")
            val routeId = root["routeId"] as? String
            val version = (root["version"] as? Double)?.toInt()
            require(routeId == changes.routeId) { "changes are for ${changes.routeId}, file is $routeId" }
            require(version == changes.from) { "changes start at v${changes.from}, file is v$version" }

            val byId = LinkedHashMap<String, Any?>()
            for (p in root["pois"] as? List<*> ?: emptyList<Any?>()) {
                val id = (p as? Map<*, *>)?.get("id") as? String ?: continue
                byId[id] = p
            }
            for (id in changes.remove) byId.remove(id)
            for (e in changes.upsert) byId[e["id"] as String] = e
            require(byId.size == changes.count) { "merged ${byId.size} stops, expected ${changes.count}" }

            fun mile(p: Any?) = ((p as Map<*, *>)["routeMile"] as? Double) ?: 0.0
            val pois = byId.entries.sortedWith(compareBy<Map.Entry<String, Any?>>({ mile(it.value) }, { it.key })).map { it.value }

            val out = LinkedHashMap<String, Any?>()
            out["routeId"] = changes.routeId
            out["version"] = changes.to.toDouble()
            out["generatedAt"] = changes.generatedAt
            out["timezoneStrategy"] = changes.timezoneStrategy
            if (changes.hoursWindow != null) out["hoursWindow"] = changes.hoursWindow
            (changes.updateUrl ?: root["updateUrl"])?.let { out["updateUrl"] = it }
            out["pois"] = pois
            val text = Json.write(out)
            // Must parse as a route file of the target version.
            val parsed = RouteFile.parse(text)
            require(parsed.data.version == changes.to && parsed.data.pois.size == changes.count) { "merged file doesn't check out" }
            return text
        }
    }
}
