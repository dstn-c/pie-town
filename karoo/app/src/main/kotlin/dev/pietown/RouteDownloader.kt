package dev.pietown

import android.content.Context
import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.models.HttpResponseState
import io.hammerhead.karooext.models.OnHttpResponse
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import pietown.core.io.Catalog
import pietown.core.io.CatalogRoute
import pietown.core.io.Chunks
import pietown.core.io.RouteCatalog
import pietown.core.io.RouteManifest
import pietown.core.io.RouteUpdates
import java.io.File

/**
 * Network side of route files, shared by the updater (extension service) and the route picker
 * (status screen). Everything goes through karoo-ext's HTTP effect, which uses Wi-Fi when the
 * Karoo has it and otherwise the phone via the Hammerhead Companion app. That effect caps
 * bodies at ~100 kB, so big files come in [Chunks.SIZE] pieces and are checked as a whole
 * against the manifest (size + SHA-256) before use.
 */
object RouteDownloader {
    /** The server the catalog comes from when no route is loaded yet. */
    const val DEFAULT_CATALOG = "https://pie-town-routes.pages.dev/catalog"
    private const val HTTP_TIMEOUT_MS = 90_000L

    suspend fun get(karoo: KarooSystemService, url: String): ByteArray {
        val request = OnHttpResponse.MakeHttpRequest(
            method = "GET",
            url = url,
            headers = mapOf("Cache-Control" to "no-cache", "User-Agent" to "PieTown/0.1"),
            waitForConnection = false,
        )
        val done = withTimeoutOrNull(HTTP_TIMEOUT_MS) {
            callbackFlow {
                val id = karoo.addConsumer(
                    request,
                    onError = { msg -> close(IllegalStateException(msg)) },
                ) { event: OnHttpResponse ->
                    (event.state as? HttpResponseState.Complete)?.let { trySend(it) }
                }
                awaitClose { karoo.removeConsumer(id) }
            }.first()
        } ?: error("no connection (timed out)")
        done.error?.let { error(it) }
        if (done.statusCode !in 200..299) error("HTTP ${done.statusCode}")
        return done.body ?: error("empty response")
    }

    suspend fun catalog(karoo: KarooSystemService, url: String = DEFAULT_CATALOG): List<CatalogRoute> =
        Catalog.parse(String(get(karoo, url), Charsets.UTF_8))

    suspend fun manifest(karoo: KarooSystemService, manifestUrl: String): RouteManifest =
        RouteManifest.parse(String(get(karoo, manifestUrl), Charsets.UTF_8))

    /**
     * Downloads the version [manifest] describes into `files/routes/`, verifies it, and makes
     * it the active route (it is the newest file written). [progress] gets short status lines.
     */
    suspend fun install(
        context: Context,
        karoo: KarooSystemService,
        manifestUrl: String,
        manifest: RouteManifest,
        progress: (String) -> Unit,
    ) {
        val dir = RouteStore.routesDir(context)
        val tmp = File(dir, "${manifest.file}.tmp")
        val fileUrl = manifest.fileUrl(manifestUrl)
        val kb = (manifest.bytes + 1023) / 1024
        if (manifest.bytes <= RouteUpdates.SMALL_LIMIT) {
            progress("Downloading v${manifest.version} ($kb KB)…")
            tmp.writeBytes(get(karoo, fileUrl))
        } else {
            val parts = Chunks.plan(manifest.bytes)
            tmp.outputStream().use { out ->
                parts.forEachIndexed { i, range ->
                    progress("Downloading v${manifest.version}: part ${i + 1} of ${parts.size} ($kb KB)…")
                    val bytes = get(karoo, Chunks.url(fileUrl, range))
                    val expected = range.last - range.first + 1
                    if (bytes.size.toLong() != expected) error("part ${i + 1}: got ${bytes.size} bytes, expected $expected")
                    out.write(bytes)
                }
            }
        }
        progress("Checking v${manifest.version}…")
        try {
            RouteUpdates.verify(tmp, manifest)
        } catch (e: IllegalArgumentException) {
            tmp.delete()
            throw e
        }
        val target = File(dir, manifest.file)
        target.delete()
        if (!tmp.renameTo(target)) error("couldn't save ${target.name}")
        prune(dir, manifest.routeId)
        RouteStore.refresh(context)
    }

    /** Keep the two newest downloaded versions of [routeId]; drop leftovers from failed downloads. */
    fun prune(dir: File, routeId: String) {
        dir.listFiles { f -> f.name.endsWith(".tmp") }?.forEach { it.delete() }
        dir.listFiles()
            ?.mapNotNull { f -> RouteCatalog.parseName(f.name)?.takeIf { it.first == routeId }?.let { f to it.second } }
            ?.sortedByDescending { it.second }
            ?.drop(2)
            ?.forEach { (f, _) -> f.delete() }
    }
}
