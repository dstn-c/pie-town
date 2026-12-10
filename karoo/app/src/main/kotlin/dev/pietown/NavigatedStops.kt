package dev.pietown

import android.content.Context
import io.hammerhead.karooext.KarooSystemService
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import pietown.core.match.RouteLine
import pietown.core.match.RouteMatcher
import pietown.core.match.StopBuilder
import pietown.core.match.TileRecord
import pietown.core.model.RoutePoi
import timber.log.Timber

/**
 * Stops along the route the Karoo is navigating (PLAN §5c steps 2–3, first version).
 *
 * When a new route line arrives, fetches the website's stop-map squares along it (the files
 * /tiles/v2/<square>.json the website already uses) over the phone or Wi-Fi, keeps them on the
 * device, and builds the stops with the same rules as the website. Everything after the
 * download runs offline: a cached square is used whenever the download fails.
 *
 * Known gaps until the server's stop packs exist: riders' fixes aren't included, opening
 * hours use the simple on-device parser, and the few city squares over the Karoo's 100 KB
 * download limit can't be fetched.
 */
object NavigatedStops {
    sealed interface State {
        data object NoLine : State
        data class Finding(val done: Int, val total: Int) : State
        data class Ready(
            val line: RouteLine,
            val pois: List<RoutePoi>,
            val squares: Int,
            /** Squares we have neither downloaded nor cached (no signal, or too big to fetch). */
            val missing: Int,
            /** Squares older than [REFRESH_MS] that couldn't be refreshed. */
            val stale: Int,
            val at: Instant,
        ) : State
    }

    private val _state = MutableStateFlow<State>(State.NoLine)
    val state: StateFlow<State> = _state.asStateFlow()

    private const val BASE = "https://pie-town-routes.pages.dev/tiles/v2/"
    private const val REFRESH_MS = 7 * 24 * 3600_000L
    private const val RETRY_MS = 120_000L
    /** Wait for the line to settle (reroutes can arrive in bursts). */
    private const val SETTLE_MS = 3_000L

    private var job: Job? = null

    fun start(context: Context, karoo: KarooSystemService, scope: CoroutineScope) {
        if (job != null) return
        val dir = File(RouteStore.baseDir(context), "squares/v2").apply { mkdirs() }
        job = scope.launch {
            NavigatedLine.info.collectLatest { info ->
                val line = NavigatedLine.line
                if (info == null || line == null) { _state.value = State.NoLine; return@collectLatest }
                // A different route (not a reroute of this one): don't show the old route's stops.
                val cur = _state.value
                if (cur !is State.Ready || Math.abs(cur.line.lengthM - line.lengthM) > 0.05 * line.lengthM) {
                    _state.value = State.Finding(0, 0)
                }
                delay(SETTLE_MS)
                while (true) {
                    val missing = find(karoo, dir, line)
                    if (missing == 0) break
                    delay(RETRY_MS) // try the missing squares again; cancelled by the next route
                }
            }
        }
    }

    fun stop() { job?.cancel(); job = null }

    /** Loads the squares along [line], builds its stops, publishes them. Returns squares still missing. */
    private suspend fun find(karoo: KarooSystemService, dir: File, line: RouteLine): Int {
        val cells = RouteMatcher.cellsNear(line).sorted()
        val records = ArrayList<TileRecord>()
        var missing = 0
        var stale = 0
        cells.forEachIndexed { i, cell ->
            if (_state.value !is State.Ready) _state.value = State.Finding(i, cells.size)
            val file = File(dir, "$cell.json")
            val fresh = file.exists() && System.currentTimeMillis() - file.lastModified() < REFRESH_MS
            val text: String? = if (fresh) file.readText() else download(karoo, cell, file) ?: file.takeIf { it.exists() }?.readText()?.also { stale++ }
            if (text == null) { missing++; return@forEachIndexed }
            try {
                records += TileRecord.parseTile(text)
            } catch (e: RuntimeException) {
                Timber.w(e, "Square $cell didn't parse")
                file.delete()
                missing++
            }
        }
        val pois = StopBuilder.build(line, records)
        Timber.i("Stops: ${pois.size} from ${cells.size} squares ($missing missing, $stale stale)")
        _state.value = State.Ready(line, pois, cells.size, missing, stale, Instant.now())
        return missing
    }

    /** Downloads one square and saves it; null if it couldn't be fetched. An empty square is saved as []. */
    private suspend fun download(karoo: KarooSystemService, cell: String, file: File): String? = try {
        val text = String(RouteDownloader.get(karoo, "$BASE$cell.json"), Charsets.UTF_8)
        TileRecord.parseTile(text) // check before saving
        writeAtomically(file, text)
        text
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (e: Exception) {
        if (e.message == "HTTP 404") {
            // No stops in this square (or not covered by the stop map yet).
            writeAtomically(file, "[]")
            "[]"
        } else {
            Timber.w("Square $cell: ${e.message}")
            null
        }
    }

    private fun writeAtomically(file: File, text: String) {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
    }
}
