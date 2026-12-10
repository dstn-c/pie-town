package dev.pietown

import android.content.Context
import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.models.HttpResponseState
import io.hammerhead.karooext.models.OnHttpResponse
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import pietown.core.io.RouteCatalog
import pietown.core.io.RouteChanges
import pietown.core.io.RouteManifest
import pietown.core.io.RouteUpdates
import pietown.core.io.UpdateDecision
import timber.log.Timber
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant

/** Last update check, for the status screen. [busy] while a check or download is running. */
data class UpdateStatus(val at: Instant?, val message: String, val busy: Boolean = false)

/**
 * Keeps the active route file current (docs/route-delivery.md). The route file names its own
 * `updateUrl` (a `latest.json` manifest); when the Karoo has a connection, this checks it at
 * start and then every [INTERVAL_MS], or right away when [requestCheck] is called.
 *
 * - The manifest goes through karoo-ext's HTTP effect: Wi-Fi, or the phone via the Companion app.
 * - A new route file under [RouteUpdates.SMALL_LIMIT] goes the same way. Bigger files use the
 *   app's own HTTP client, which needs Wi-Fi; without it the check fails and is retried later.
 * - A download is only used once its size, SHA-256, parse and routeId/version all check out
 *   (written to `.tmp`, then renamed). The old version stays until then: the ride never waits
 *   on the network.
 */
class RouteUpdater(
    private val context: Context,
    private val karoo: KarooSystemService,
    private val scope: CoroutineScope,
) {
    private val lock = Mutex()
    private var job: Job? = null
    private var lastAttemptMs = 0L
    private var lastUrl: String? = null

    fun start() {
        job = scope.launch {
            launch { requests.collect { if (it > 0) check(reason = "requested") } }
            while (true) {
                val loaded = RouteStore.state.value as? RouteState.Loaded
                val url = loaded?.route?.updateUrl
                val due = System.currentTimeMillis() - lastAttemptMs >= INTERVAL_MS
                if (url != null && (due || url != lastUrl)) check(reason = "scheduled")
                delay(60_000L)
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    private suspend fun check(reason: String) = lock.withLock {
        lastAttemptMs = System.currentTimeMillis()
        val loaded = RouteStore.state.value as? RouteState.Loaded ?: return@withLock
        val manifestUrl = loaded.route.updateUrl ?: run {
            report("This route file has no update URL")
            return@withLock
        }
        lastUrl = manifestUrl
        val current = loaded.route.data
        Timber.i("Update check ($reason): $manifestUrl, have ${current.routeId} v${current.version}")
        report("Checking for a newer version…", busy = true)
        try {
            val manifestBody = karooGet(manifestUrl)
            val manifest = RouteManifest.parse(String(manifestBody, Charsets.UTF_8))
            when (val d = RouteUpdates.decide(manifestUrl, manifest, current.routeId, current.version)) {
                UpdateDecision.UpToDate -> report("Up to date: device v${current.version}, server v${manifest.version}")
                is UpdateDecision.Ignore -> report("Ignored: ${d.reason}")
                is UpdateDecision.Download -> {
                    // Big file: first try just the changes since our version (fits the phone link).
                    if (!d.small && tryChanges(manifestUrl, loaded, manifest)) return@withLock
                    val kb = (manifest.bytes + 1023) / 1024
                    report("Downloading v${manifest.version} ($kb KB, ${if (d.small) "Wi-Fi or phone" else "Wi-Fi"})…", busy = true)
                    val dir = RouteStore.routesDir(context)
                    val tmp = File(dir, "${manifest.file}.tmp")
                    if (d.small) tmp.writeBytes(karooGet(d.url)) else directGet(d.url, tmp)
                    report("Checking v${manifest.version}…", busy = true)
                    try {
                        RouteUpdates.verify(tmp, manifest)
                    } catch (e: IllegalArgumentException) {
                        tmp.delete()
                        throw e
                    }
                    val target = File(dir, manifest.file)
                    if (!tmp.renameTo(target)) error("couldn't save ${target.name}")
                    prune(dir, manifest.routeId)
                    RouteStore.refresh(context)
                    report("Updated: v${current.version} → v${manifest.version}")
                }
            }
        } catch (e: Exception) {
            Timber.w(e, "Update check failed")
            report("Check failed: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    /**
     * Fetch `changes?since=<our version>` and apply it to the current file. Returns false (use the
     * full file) if the server has no change feed (404, e.g. a static host), our version is too
     * old (410), the changes are too big for the phone link (413), or anything doesn't check out.
     */
    private suspend fun tryChanges(manifestUrl: String, loaded: RouteState.Loaded, manifest: RouteManifest): Boolean {
        val current = loaded.route.data
        val url = java.net.URI(manifestUrl).resolve("changes?since=${current.version}").toString()
        report("Fetching changes v${current.version} → v${manifest.version}…", busy = true)
        return try {
            val changes = RouteChanges.parse(String(karooGet(url), Charsets.UTF_8))
            if (changes.upToDate || changes.to != manifest.version) return false
            val merged = RouteChanges.apply(File(loaded.path).readText(), changes)
            val dir = RouteStore.routesDir(context)
            val name = RouteManifest.fileName(changes.routeId, changes.to)
            val tmp = File(dir, "$name.tmp")
            tmp.writeText(merged)
            val target = File(dir, name)
            if (!tmp.renameTo(target)) error("couldn't save $name")
            prune(dir, changes.routeId)
            RouteStore.refresh(context)
            report("Updated: v${current.version} → v${changes.to} (${changes.upsert.size} changed, ${changes.remove.size} removed)")
            true
        } catch (e: Exception) {
            Timber.i("Changes not used (${e.message}); falling back to the full file")
            false
        }
    }

    /** GET through karoo-ext (Wi-Fi or the phone). Bodies over ~100 kB are refused by Karoo. */
    private suspend fun karooGet(url: String): ByteArray {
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

    /** GET with the app's own client, streamed to [to]. Needs Wi-Fi. */
    private fun directGet(url: String, to: File) {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 20_000
            conn.readTimeout = 60_000
            conn.setRequestProperty("User-Agent", "PieTown/0.1")
            val code = conn.responseCode
            if (code !in 200..299) error("HTTP $code")
            conn.inputStream.use { input -> to.outputStream().use { input.copyTo(it) } }
        } finally {
            conn.disconnect()
        }
    }

    /** Keep the two newest downloaded versions of [routeId]; drop leftovers from failed downloads. */
    private fun prune(dir: File, routeId: String) {
        dir.listFiles { f -> f.name.endsWith(".tmp") }?.forEach { it.delete() }
        dir.listFiles()
            ?.mapNotNull { f -> RouteCatalog.parseName(f.name)?.takeIf { it.first == routeId }?.let { f to it.second } }
            ?.sortedByDescending { it.second }
            ?.drop(2)
            ?.forEach { (f, _) -> f.delete() }
    }

    private fun report(message: String, busy: Boolean = false) {
        Timber.i("Update: $message")
        _status.value = UpdateStatus(Instant.now(), message, busy)
    }

    companion object {
        /** How often to check while the extension runs. */
        const val INTERVAL_MS = 30 * 60_000L
        private const val HTTP_TIMEOUT_MS = 90_000L

        private val _status = MutableStateFlow(UpdateStatus(null, "Not checked yet"))
        val status: StateFlow<UpdateStatus> = _status.asStateFlow()

        private val requests = MutableStateFlow(0L)

        /** Ask the running extension to check now (from the status screen). */
        fun requestCheck() {
            requests.value = System.currentTimeMillis()
        }
    }
}
