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
import pietown.core.hours.HoursIntervals
import pietown.core.hours.SquareHours
import pietown.core.match.Fixes
import pietown.core.match.Geo
import pietown.core.match.RouteLine
import pietown.core.match.StopFix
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
 * squares built after a cached copy are fetched again. Squares over the Karoo's 100 KB download
 * limit come in pieces (/tiles/v2/parts/). Up to [PARALLEL] downloads run at once.
 *
 * Riders' fixes (GET /fixes for the route's squares) replace the OpenStreetMap versions of the
 * stops people edited, drop closed ones, and add stops that are only on the website.
 * Opening hours use the on-device parser; for the ~4% it can't read, the server's precomputed
 * spans (/tiles/v2/hours/<square>.json, listed on squares.txt's third line) are used.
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
            /** Riders' fixes applied, or null if they couldn't be fetched (none saved either). */
            val fixes: Int? = null,
            /** Server-computed hours by OSM element ("osm:node/1"), for hours the device can't read. */
            val hours: Map<String, HoursIntervals> = emptyMap(),
        ) : State
    }

    private val _state = MutableStateFlow<State>(State.NoLine)
    val state: StateFlow<State> = _state.asStateFlow()

    private const val BASE = "https://pie-town-routes.pages.dev/tiles/v2/"
    private const val FIXES = "https://pie-town-routes.pages.dev/fixes"
    private const val FIXES_CHUNK = 600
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
        val dir = squaresDir(context)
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

    /**
     * Squares that have stops, from /tiles/v2/squares.txt, with how many pieces each is split
     * into (1 = the whole file; more = /tiles/v2/parts/<square>.<n>.json, for squares over the
     * Karoo's 100 KB download limit).
     */
    private class SquareList(val builtAtMs: Long, val parts: Map<String, Int>, val fetchedMs: Long, val withHours: Set<String> = emptySet())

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
            lines.getOrNull(1)?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }?.associate {
                it.substringBefore('*') to (it.substringAfter('*', "1").toIntOrNull() ?: 1)
            } ?: emptyMap(), fetchedMs,
            lines.getOrNull(2)?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }?.toSet() ?: emptySet())
    } catch (e: RuntimeException) {
        null
    }

    /**
     * One file per square, or per piece of a split square, plus the server's hours for the
     * squares that have stops the device can't read (paths under hours/). Pairs of (square, path).
     */
    private fun filesFor(list: SquareList?, cells: List<String>): List<Pair<String, String>> =
        cells.flatMap { cell ->
            val n = list?.parts?.get(cell) ?: 1
            if (n <= 1) listOf(cell to "$cell.json") else (1..n).map { cell to "parts/$cell.$it.json" }
        } + cells.filter { list != null && it in list.withHours }.map { it to "hours/$it.json" }

    private class Loaded(val texts: Array<String?>, val stale: AtomicInteger, val failed: Int)

    /**
     * Makes sure [paths] are on the device: a saved copy is used while fresh (under a week old and
     * newer than the stop map), else downloaded, else the old copy (counted as stale). With
     * [keepText] false nothing is read back (region downloads), only fetched and saved.
     */
    private suspend fun loadFiles(
        karoo: KarooSystemService, dir: File, list: SquareList?, paths: List<String>, keepText: Boolean,
        progress: (Int, Int) -> Unit,
    ): Loaded = coroutineScope {
        val texts = arrayOfNulls<String>(paths.size)
        val stale = AtomicInteger()
        val failed = AtomicInteger()
        val done = AtomicInteger()
        val gate = Semaphore(PARALLEL)
        paths.mapIndexed { i, path ->
            async {
                gate.withPermit {
                    val file = File(dir, path)
                    val age = System.currentTimeMillis() - file.lastModified()
                    val fresh = file.exists() && age < REFRESH_MS && (list == null || file.lastModified() > list.builtAtMs)
                    val text = if (fresh) (if (keepText) file.readText() else "") else download(karoo, path, file)
                        ?: file.takeIf { it.exists() }?.let { stale.incrementAndGet(); if (keepText) it.readText() else "" }
                    if (text == null) failed.incrementAndGet()
                    if (keepText) texts[i] = text
                    progress(done.incrementAndGet(), paths.size)
                }
            }
        }.awaitAll()
        Loaded(texts, stale, failed.get())
    }

    /** Loads the squares along [line], builds its stops, publishes them. Returns squares still missing. */
    private suspend fun find(karoo: KarooSystemService, dir: File, line: RouteLine): Int = coroutineScope {
        val list = squareList(karoo, dir)
        // In route order; with the list, only squares that have stops (most squares are empty).
        val cells = RouteMatcher.cellsNear(line).filter { list == null || it in list.parts }
        val files = filesFor(list, cells)
        val loaded = loadFiles(karoo, dir, list, files.map { it.second }, keepText = true) { n, total ->
            if (_state.value !is State.Ready) _state.value = State.Finding(n, total)
        }
        val texts = loaded.texts
        val stale = loaded.stale
        val records = ArrayList<TileRecord>()
        val hours = HashMap<String, HoursIntervals>()
        val missingCells = HashSet<String>()
        files.forEachIndexed { i, (cell, path) ->
            val text = texts[i]
            if (text == null) { if (!path.startsWith("hours/")) missingCells += cell; return@forEachIndexed }
            try {
                if (path.startsWith("hours/")) hours += SquareHours.parse(text) else records += TileRecord.parseTile(text)
            } catch (e: RuntimeException) {
                Timber.w(e, "Square $path didn't parse")
                File(dir, path).delete()
                if (!path.startsWith("hours/")) missingCells += cell
            }
        }
        val missing = missingCells.size
        val built = StopBuilder.build(line, records)
        val fixes = fixes(karoo, dir, RouteMatcher.cellsNear(line).toList())
        val pois = if (fixes != null) Fixes.apply(line, built, fixes) else built
        Timber.i("Stops: ${pois.size} from ${cells.size} squares ($missing missing, ${stale.get()} stale), ${fixes?.size ?: "no"} fixes")
        // A rider's fix replaces the stop's hours, so the server's spans for it no longer apply.
        fixes?.forEach { hours.remove(it.id.substringBefore('#')) }
        _state.value = State.Ready(line, pois, cells.size, missing, stale.get(), Instant.now(), fixes?.size, hours)
        missing
    }

    /**
     * Riders' fixes for the route's squares (GET /fixes), saved per route so they work offline.
     * Null when never fetched for these squares and there's no connection.
     */
    private suspend fun fixes(karoo: KarooSystemService, dir: File, cells: List<String>): List<StopFix>? {
        val key = Integer.toHexString(cells.sorted().joinToString(",").hashCode())
        val out = ArrayList<StopFix>()
        // The server takes up to 800 squares a request; very long routes take several.
        for ((i, chunk) in cells.chunked(FIXES_CHUNK).withIndex()) {
            val file = File(dir, "fixes-$key-$i.json")
            val text = try {
                String(RouteDownloader.get(karoo, "$FIXES?cells=${chunk.joinToString(",")}"), Charsets.UTF_8)
                    .also { Fixes.parse(it); writeAtomically(file, it) }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Timber.w("Fixes: ${e.message}")
                file.takeIf { it.exists() }?.readText()
            }
            out += if (text != null) {
                try { Fixes.parse(text) } catch (e: RuntimeException) { return null }
            } else {
                // Offline and never fetched for this route: use any saved fixes for these squares
                // (from other routes or a region download).
                savedFixes(dir, chunk.toSet()) ?: return null
            }
        }
        return out.distinctBy { it.id }
    }

    /** Every saved fix in [cells], newest file first; null if none were ever saved. */
    private fun savedFixes(dir: File, cells: Set<String>): List<StopFix>? {
        val files = dir.listFiles { f -> f.name.startsWith("fixes-") && f.name.endsWith(".json") }
            ?.sortedByDescending { it.lastModified() } ?: return null
        if (files.isEmpty()) return null
        val seen = HashSet<String>()
        return files.flatMap { f -> runCatching { Fixes.parse(f.readText()) }.getOrDefault(emptyList()) }
            .filter { Geo.cellOf(it.lat, it.lon) in cells && seen.add(it.id) }
    }

    // --- Regions: whole states before a trip (PLAN §5c step 4) ---

    data class Region(val id: String, val name: String, val squares: List<String>, val bytes: Long)

    fun squaresDir(context: Context) = File(RouteStore.baseDir(context), "squares/v2").apply { mkdirs() }

    /** The regions on offer (/tiles/v2/regions.json), saved for offline; null if never fetched. */
    suspend fun regions(karoo: KarooSystemService, context: Context): List<Region>? {
        val file = File(squaresDir(context), "regions.json")
        val text = try {
            String(RouteDownloader.get(karoo, "${BASE}regions.json"), Charsets.UTF_8).also { parseRegions(it); writeAtomically(file, it) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Timber.w("Regions: ${e.message}")
            file.takeIf { it.exists() }?.readText()
        } ?: return null
        return runCatching { parseRegions(text) }.getOrNull()
    }

    private fun parseRegions(text: String): List<Region> {
        val root = pietown.core.io.Json.parse(text) as Map<*, *>
        return (root["regions"] as List<*>).map { r ->
            val m = r as Map<*, *>
            Region(m["id"] as String, m["name"] as String, (m["squares"] as List<*>).map { it as String }, (m["bytes"] as Number).toLong())
        }
    }

    /** Squares of [region] already on the device. */
    fun downloadedSquares(context: Context, region: Region): Int {
        val dir = squaresDir(context)
        return region.squares.count { File(dir, "$it.json").exists() || File(dir, "parts/$it.1.json").exists() }
    }

    /**
     * Downloads every square of [region] (and its hours and riders' fixes) so routes there work
     * with no signal. Squares already fresh are skipped. Returns how many files couldn't be fetched.
     */
    suspend fun downloadRegion(karoo: KarooSystemService, context: Context, region: Region, progress: (Int, Int) -> Unit): Int {
        val dir = squaresDir(context)
        val list = squareList(karoo, dir)
        val paths = filesFor(list, region.squares).map { it.second }
        val loaded = loadFiles(karoo, dir, list, paths, keepText = false, progress)
        // Riders' fixes for the region, saved like a route's so they're found offline.
        val key = "region-" + region.id.replace('/', '-')
        for ((i, chunk) in region.squares.chunked(FIXES_CHUNK).withIndex()) {
            try {
                val text = String(RouteDownloader.get(karoo, "$FIXES?cells=${chunk.joinToString(",")}"), Charsets.UTF_8)
                Fixes.parse(text)
                writeAtomically(File(dir, "fixes-$key-$i.json"), text)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Timber.w("Region fixes: ${e.message}")
            }
        }
        return loaded.failed
    }

    /** Downloads one square and saves it; null if it couldn't be fetched. An empty square is saved as []. */
    private suspend fun download(karoo: KarooSystemService, path: String, file: File): String? = try {
        val text = String(RouteDownloader.get(karoo, "$BASE$path"), Charsets.UTF_8)
        if (path.startsWith("hours/")) SquareHours.parse(text) else TileRecord.parseTile(text) // check before saving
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
            Timber.w("Square $path: ${e.message}")
            null
        }
    }

    private fun writeAtomically(file: File, text: String) {
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.writeText(text)
        if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
    }
}
