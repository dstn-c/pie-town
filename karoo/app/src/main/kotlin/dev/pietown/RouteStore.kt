package dev.pietown

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import pietown.core.io.RouteCandidate
import pietown.core.io.RouteCatalog
import pietown.core.io.RouteFile
import timber.log.Timber
import java.io.File

/** What the active route file looks like right now. */
sealed interface RouteState {
    val path: String

    data class Missing(override val path: String) : RouteState
    data class Failed(override val path: String, val message: String) : RouteState
    data class Loaded(override val path: String, val route: RouteFile, val modifiedMs: Long) : RouteState
}

/**
 * Route files on the device (docs/route-delivery.md):
 *
 * - `files/route.json`: pushed by hand over USB (developer path),
 *     adb push my-route.json /sdcard/Android/data/dev.pietown/files/route.json
 * - `files/routes/<routeId>.v<version>.json`: downloaded by [RouteUpdater].
 *
 * The active file is picked by [RouteCatalog.pick]: the routeId of the most recently written
 * file, at its highest version. [refresh] only re-reads when the directory listing changes,
 * so it is cheap to call often. Everything here works offline.
 */
object RouteStore {
    const val FILE_NAME = "route.json"
    const val ROUTES_DIR = "routes"

    private val _state = MutableStateFlow<RouteState>(RouteState.Missing(""))
    val state: StateFlow<RouteState> = _state.asStateFlow()

    fun baseDir(context: Context): File = context.getExternalFilesDir(null) ?: context.filesDir
    fun pushedFile(context: Context): File = File(baseDir(context), FILE_NAME)
    fun routesDir(context: Context): File = File(baseDir(context), ROUTES_DIR).apply { mkdirs() }

    private var lastListing: String? = null
    private var pushedHeader: Pair<String, Pair<String, Int>?>? = null // "path:mtime" -> (routeId, version)

    /** Call off the main thread: parsing a Tour Divide file takes a moment. */
    @Synchronized
    fun refresh(context: Context, force: Boolean = false) {
        val pushed = pushedFile(context)
        val downloaded = routesDir(context).listFiles { f -> f.isFile && RouteCatalog.parseName(f.name) != null }.orEmpty()
        val listing = (listOf(pushed).filter { it.isFile } + downloaded)
            .joinToString("|") { "${it.name}:${it.lastModified()}:${it.length()}" }
        if (!force && listing == lastListing) return
        lastListing = listing

        val candidates = buildList {
            if (pushed.isFile) header(pushed)?.let { (id, v) -> add(RouteCandidate(pushed.absolutePath, id, v, pushed.lastModified())) }
            for (f in downloaded) {
                val (id, v) = RouteCatalog.parseName(f.name) ?: continue
                add(RouteCandidate(f.absolutePath, id, v, f.lastModified()))
            }
        }
        val pick = RouteCatalog.pick(candidates)
        if (pick == null) {
            _state.value = if (pushed.isFile) {
                RouteState.Failed(pushed.absolutePath, "Not a Pie Town route file (no routeId/version)")
            } else {
                RouteState.Missing(pushed.absolutePath)
            }
            return
        }
        val current = _state.value
        if (!force && current is RouteState.Loaded && current.path == pick.path && current.modifiedMs == pick.modifiedMs) return
        _state.value = try {
            val started = System.currentTimeMillis()
            val route = RouteFile.parse(File(pick.path).readText())
            Timber.i("Loaded ${route.data.routeId} v${route.data.version} (${pick.path}) in ${System.currentTimeMillis() - started} ms")
            RouteState.Loaded(pick.path, route, pick.modifiedMs)
        } catch (e: Exception) {
            Timber.w(e, "Couldn't read ${pick.path}")
            RouteState.Failed(pick.path, e.message ?: e.javaClass.simpleName)
        }
    }

    /** routeId and version of the pushed file, read from its first bytes (the prep tool writes them first). */
    private fun header(f: File): Pair<String, Int>? {
        val key = "${f.absolutePath}:${f.lastModified()}"
        pushedHeader?.let { (k, v) -> if (k == key) return v }
        val head = f.bufferedReader().use { r -> CharArray(4096).let { buf -> String(buf, 0, maxOf(0, r.read(buf))) } }
        val id = Regex("\"routeId\"\\s*:\\s*\"([^\"]+)\"").find(head)?.groupValues?.get(1)
        val version = Regex("\"version\"\\s*:\\s*(\\d+)").find(head)?.groupValues?.get(1)?.toIntOrNull()
        val result = if (id != null && version != null) id to version else null
        pushedHeader = key to result
        return result
    }
}
