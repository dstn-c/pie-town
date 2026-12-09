package dev.pietown

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import pietown.core.io.RouteFile
import timber.log.Timber
import java.io.File

/** What the route file looks like right now. */
sealed interface RouteState {
    val path: String

    data class Missing(override val path: String) : RouteState
    data class Failed(override val path: String, val message: String) : RouteState
    data class Loaded(override val path: String, val route: RouteFile, val modifiedMs: Long) : RouteState
}

/**
 * The route file on the device. v0 delivery is a file pushed over USB:
 *
 *   adb push tour-divide-2027.json /sdcard/Android/data/dev.pietown/files/route.json
 *
 * (Wi-Fi download comes later, PLAN decision 2026-12-08.) Everything after the push is offline.
 * [refresh] reloads only when the file's modification time changes, so it is cheap to call often.
 */
object RouteStore {
    const val FILE_NAME = "route.json"

    private val _state = MutableStateFlow<RouteState>(RouteState.Missing(""))
    val state: StateFlow<RouteState> = _state.asStateFlow()

    fun file(context: Context): File = File(context.getExternalFilesDir(null), FILE_NAME)

    /** Call off the main thread: parsing a Tour Divide file takes a moment. */
    @Synchronized
    fun refresh(context: Context) {
        val f = file(context)
        val path = f.absolutePath
        if (!f.isFile) {
            if (_state.value !is RouteState.Missing || _state.value.path != path) _state.value = RouteState.Missing(path)
            return
        }
        val modified = f.lastModified()
        val current = _state.value
        if (current is RouteState.Loaded && current.path == path && current.modifiedMs == modified) return
        if (current is RouteState.Failed && current.path == path && failedAt == modified) return
        _state.value = try {
            val started = System.currentTimeMillis()
            val route = RouteFile.parse(f.readText())
            Timber.i("Loaded ${route.data.routeId}: ${route.data.pois.size} POIs in ${System.currentTimeMillis() - started} ms")
            RouteState.Loaded(path, route, modified)
        } catch (e: Exception) {
            Timber.w(e, "Couldn't read route file")
            failedAt = modified
            RouteState.Failed(path, e.message ?: e.javaClass.simpleName)
        }
    }

    private var failedAt = 0L
}
