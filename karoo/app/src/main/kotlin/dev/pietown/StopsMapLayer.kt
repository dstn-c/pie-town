package dev.pietown

import io.hammerhead.karooext.internal.Emitter
import io.hammerhead.karooext.models.HidePolyline
import io.hammerhead.karooext.models.HideSymbols
import io.hammerhead.karooext.models.MapEffect
import io.hammerhead.karooext.models.ShowPolyline
import io.hammerhead.karooext.models.ShowSymbols
import io.hammerhead.karooext.models.Symbol
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import pietown.core.match.LatLon
import pietown.core.match.Polyline
import pietown.core.status.AheadLine

/**
 * Stops ahead on the Karoo's own map (PLAN §5c, "approach 2"): a pin for each of the next stops,
 * labelled with its open state and ETA, and a line from the route to each stop that's off it,
 * so riders can see the detour without leaving their route's navigation.
 *
 * Only re-sends what changed (labels change at most once a minute, with the ETA).
 */
class StopsMapLayer(private val ui: StateFlow<ResupplyUi>, private val scope: CoroutineScope) {

    fun start(emitter: Emitter<MapEffect>): Job {
        var shownPins = emptyMap<String, Symbol.POI>()
        var shownLines = emptyMap<String, String>()
        val job = scope.launch {
            ui.collect { state ->
                val stops = (state as? ResupplyUi.Ready)?.ahead.orEmpty().take(MAX_PINS)
                val line = NavigatedLine.line

                val pins = stops.associate { s ->
                    val id = "stop:${s.poiId}"
                    id to Symbol.POI(id = id, lat = s.lat, lng = s.lon, type = type(s), name = label(s))
                }
                val lines = HashMap<String, String>()
                if (line != null) {
                    for (s in stops) {
                        if (s.detourM < MIN_DETOUR_M) continue
                        val onRoute = line.pointAt(s.routeM)
                        lines["detour:${s.poiId}"] = Polyline.encode(listOf(onRoute, LatLon(s.lat, s.lon)), 5)
                    }
                }

                val gone = shownPins.keys - pins.keys
                if (gone.isNotEmpty()) emitter.onNext(HideSymbols(gone.toList()))
                val changed = pins.values.filter { shownPins[it.id] != it }
                if (changed.isNotEmpty()) emitter.onNext(ShowSymbols(changed))
                for (id in shownLines.keys - lines.keys) emitter.onNext(HidePolyline(id))
                for ((id, enc) in lines) if (shownLines[id] != enc) emitter.onNext(ShowPolyline(id, enc, DETOUR_COLOR, DETOUR_WIDTH))
                shownPins = pins
                shownLines = lines
            }
        }
        emitter.setCancellable { job.cancel() }
        return job
    }

    private fun type(s: AheadLine) = when (s.category) {
        "food" -> Symbol.POI.Types.FOOD
        "water" -> Symbol.POI.Types.WATER
        "lodging" -> if (s.fullName.contains("camp", ignoreCase = true)) Symbol.POI.Types.CAMPING else Symbol.POI.Types.LODGING
        "bike" -> Symbol.POI.Types.BIKE_SHOP
        else -> Symbol.POI.Types.GENERIC
    }

    /** "Overland Foods · OPEN till 21:00 · 14:05" (the map shows the name in the POI popup). */
    private fun label(s: AheadLine) =
        listOf(s.fullName, listOf(s.stateLabel, s.detail).filter { it.isNotEmpty() }.joinToString(" "), "ETA ${s.eta}")
            .joinToString(" · ")

    private companion object {
        const val MAX_PINS = 20
        /** Stops closer to the route than this get no line. */
        const val MIN_DETOUR_M = 100.0
        const val DETOUR_COLOR = 0xFFE0A800.toInt() // Pie Town gold
        const val DETOUR_WIDTH = 6
    }
}
