package pietown.core.io

import java.io.File
import java.io.InputStream
import java.net.URI
import java.security.MessageDigest

/**
 * `latest.json` (docs/route-delivery.md, PR #18): the small manifest the Karoo checks to see
 * whether a newer route file exists.
 */
data class RouteManifest(
    val routeId: String,
    val version: Int,
    val generatedAt: String,
    /** Always `<routeId>.v<version>.json`, relative to the manifest URL. */
    val file: String,
    /** Size and SHA-256 of the decoded file (what lands on disk). */
    val bytes: Long,
    val sha256: String,
) {
    companion object {
        private val ROUTE_ID = Regex("^[a-z0-9][a-z0-9-]{0,63}$")
        private val SHA = Regex("^[0-9a-f]{64}$")

        /** Parses and validates; throws [IllegalArgumentException] with every problem found. */
        fun parse(text: String): RouteManifest {
            val m = Json.parse(text) as? Map<*, *> ?: throw IllegalArgumentException("manifest: expected an object")
            val errors = mutableListOf<String>()
            val routeId = m["routeId"] as? String
            if (routeId == null || !ROUTE_ID.matches(routeId)) errors += "bad routeId"
            val version = (m["version"] as? Double)?.takeIf { it >= 1 && it == Math.floor(it) }?.toInt()
            if (version == null) errors += "bad version"
            val generatedAt = m["generatedAt"] as? String
            if (generatedAt == null) errors += "bad generatedAt"
            val file = m["file"] as? String
            if (routeId != null && version != null && file != fileName(routeId, version)) {
                errors += "file must be <routeId>.v<version>.json"
            }
            val bytes = (m["bytes"] as? Double)?.takeIf { it >= 1 && it == Math.floor(it) }?.toLong()
            if (bytes == null) errors += "bad bytes"
            val sha = m["sha256"] as? String
            if (sha == null || !SHA.matches(sha)) errors += "bad sha256"
            if (errors.isNotEmpty()) throw IllegalArgumentException("manifest: " + errors.joinToString("; "))
            return RouteManifest(routeId!!, version!!, generatedAt!!, file!!, bytes!!, sha!!)
        }

        fun fileName(routeId: String, version: Int) = "$routeId.v$version.json"
    }

    /** The route file's absolute URL, resolved against the manifest's URL. */
    fun fileUrl(manifestUrl: String): String = URI(manifestUrl).resolve(file).toString()
}

/** What to do after reading a manifest. */
sealed interface UpdateDecision {
    data object UpToDate : UpdateDecision
    data class Ignore(val reason: String) : UpdateDecision

    /** Fetch [url]. [small] = fits karoo-ext's HTTP effect (works over the phone, too). */
    data class Download(val url: String, val manifest: RouteManifest, val small: Boolean) : UpdateDecision
}

object RouteUpdates {
    /** karoo-ext's MakeHttpRequest caps bodies at 100,000 bytes; leave room for headers. */
    const val SMALL_LIMIT = 90_000L

    fun decide(manifestUrl: String, manifest: RouteManifest, currentRouteId: String, currentVersion: Int): UpdateDecision = when {
        manifest.routeId != currentRouteId -> UpdateDecision.Ignore("manifest is for ${manifest.routeId}, not $currentRouteId")
        manifest.version <= currentVersion -> UpdateDecision.UpToDate
        else -> UpdateDecision.Download(manifest.fileUrl(manifestUrl), manifest, manifest.bytes <= SMALL_LIMIT)
    }

    /**
     * Checks a downloaded file against its manifest: size, SHA-256, parses, and the parsed
     * routeId/version match. Returns the parsed route, or throws [IllegalArgumentException].
     */
    fun verify(file: File, manifest: RouteManifest): RouteFile {
        val size = file.length()
        require(size == manifest.bytes) { "size ${size} ≠ ${manifest.bytes}" }
        val sha = file.inputStream().use { sha256(it) }
        require(sha == manifest.sha256) { "sha256 mismatch" }
        val route = RouteFile.parse(file.readText())
        require(route.data.routeId == manifest.routeId && route.data.version == manifest.version) {
            "file is ${route.data.routeId} v${route.data.version}, manifest says ${manifest.routeId} v${manifest.version}"
        }
        return route
    }

    fun sha256(input: InputStream): String {
        val md = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            md.update(buf, 0, n)
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}

/**
 * Which route file is active, among a hand-pushed `route.json` (developer path) and
 * downloaded `routes/<routeId>.v<version>.json` files.
 *
 * The active route is the routeId of the most recently written file (so pushing a new route
 * over USB switches to it); within that routeId, the highest version wins.
 */
data class RouteCandidate(val path: String, val routeId: String, val version: Int, val modifiedMs: Long)

object RouteCatalog {
    private val NAME = Regex("^([a-z0-9][a-z0-9-]{0,63})\\.v(\\d+)\\.json$")

    /** routeId and version from a downloaded file's name, or null. */
    fun parseName(name: String): Pair<String, Int>? =
        NAME.matchEntire(name)?.let { it.groupValues[1] to it.groupValues[2].toInt() }

    fun pick(candidates: List<RouteCandidate>): RouteCandidate? {
        val newestFile = candidates.maxByOrNull { it.modifiedMs } ?: return null
        return candidates
            .filter { it.routeId == newestFile.routeId }
            .maxWithOrNull(compareBy<RouteCandidate> { it.version }.thenBy { it.modifiedMs })
    }
}
