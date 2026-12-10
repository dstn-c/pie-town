package dev.pietown

import android.content.Context
import io.hammerhead.karooext.KarooSystemService
import java.io.File
import java.time.Instant
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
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
 * /tiles/v2/squares.txt lists the squares that have stops, so empty ones aren't fetched, and
 * squares built after a cached copy are fetched again. Up to [PARALLEL] downloads run at once.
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
    private const val RETRIES = 10
    private const val LIST_REFRESH_MS = 24 * 3600_000L
    /** Squares downloaded at once (each goes through the phone; one at a time was slow). */
    private const val PARALLEL = 4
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
                // Try missing squares again a few times (no signal yet); a square over the Karoo's
                // 100 KB limit never arrives, so don't keep trying all ride.
                for (attempt in 1..RETRIES) {
                    if (find(karoo, dir, line) == 0) break
                    delay(RETRY_MS) // cancelled by the next route
                }
            }
        }
    }

    fun stop() { job?.cancel(); job = null }

    /** Squares that have stops, from /tiles/v2/squares.txt; null until fetched once. */
    private class SquareList(val builtAtMs: Long, val withStops: Set<String>, val fetchedMs: Long)

    @Volatile private var squareList: SquareList? = null

    /** The list of squares with stops: cached on the device, refreshed every [LIST_REFRESH_MS]. */
    private suspend fun squareList(karoo: KarooSystemService, dir: File): SquareList? {
        val file = File(dir, "squares.txt")
        val known = squareList ?: file.takeIf { it.exists() }?.let { parseList(it.readText(), it.lastModified()) }
        if (known != null && System.currentTimeMillis() - known.fetchedMs < LIST_REFRESH_MS) return known.also { squareList = it }
        val fetched = try {
            val text = String(RouteDownloader.get(karoo, "${BASE}squares.txt"), Charsets.UTF_8)
            parseList(text, System.currentTimeMillis())?.also { writeAtomically(file, text) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Timber.w("Square list: ${e.message}")
            null
        }
        return (fetched ?: known).also { squareList = it }
    }

    private fun parseList(text: String, fetchedMs: Long): SquareList? = try {
        val lines = text.trim().lines()
        SquareList(Instant.parse(lines[0].trim()).toEpochMilli(),
            lines.getOrNull(1)?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }?.toSet() ?: emptySet(), fetchedMs)
    } catch (e: RuntimeException) {
        null
    }

    /** Loads the squares along [line], builds its stops, publishes them. Returns squares still missing. */
    private suspend fun find(karoo: KarooSystemService, dir: File, line: RouteLine): Int = coroutineScope {
        val list = squareList(karoo, dir)
        // In route order; with the list, only squares that have stops (most squares are empty).
        val cells = RouteMatcher.cellsNear(line).filter { list == null || it in list.withStops }
        val texts = arrayOfNulls<String>(cells.size)
        val stale = AtomicInteger()
        val done = AtomicInteger()
        val gate = Semaphore(PARALLEL)
        cells.mapIndexed { i, cell ->
            async {
                gate.withPermit {
                    val file = File(dir, "$cell.json")
                    val age = System.currentTimeMillis() - file.lastModified()
                    val fresh = file.exists() && age < REFRESH_MS && (list == null || file.lastModified() > list.builtAtMs)
                    texts[i] = if (fresh) file.readText() else download(karoo, cell, file)
                        ?: file.takeIf { it.exists() }?.readText()?.also { stale.incrementAndGet() }
                    val n = done.incrementAndGet()
                    if (_state.value !is State.Ready) _state.value = State.Finding(n, cells.size)
                }
            }
        }.awaitAll()
        val records = ArrayList<TileRecord>()
        var missing = 0
        cells.forEachIndexed { i, cell ->
            val text = texts[i]
            if (text == null) { missing++; return@forEachIndexed }
            try {
                records += TileRecord.parseTile(text)
            } catch (e: RuntimeException) {
                Timber.w(e, "Square $cell didn't parse")
                File(dir, "$cell.json").delete()
                missing++
            }
        }
        val pois = StopBuilder.build(line, records)
        Timber.i("Stops: ${pois.size} from ${cells.size} squares ($missing missing, ${stale.get()} stale)")
        _state.value = State.Ready(line, pois, cells.size, missing, stale.get(), Instant.now())
        missing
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
