package dev.pietown

import android.content.Context
import androidx.compose.ui.unit.DpSize
import androidx.glance.appwidget.ExperimentalGlanceRemoteViewsApi
import androidx.glance.appwidget.GlanceRemoteViews
import io.hammerhead.karooext.extension.DataTypeImpl
import io.hammerhead.karooext.internal.ViewEmitter
import io.hammerhead.karooext.models.UpdateGraphicConfig
import io.hammerhead.karooext.models.ViewConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import pietown.core.status.CategorySummary
import pietown.core.status.OpenState
import pietown.core.status.SummaryLine
import timber.log.Timber

/** The Resupply data field (graphical). */
@OptIn(ExperimentalGlanceRemoteViewsApi::class)
class ResupplyDataType(
    private val tracker: ResupplyTracker,
    extension: String,
) : DataTypeImpl(extension, "resupply") {

    private val glance = GlanceRemoteViews()

    override fun startView(context: Context, config: ViewConfig, emitter: ViewEmitter) {
        emitter.onNext(UpdateGraphicConfig(showHeader = false))
        val heightDp = config.viewSize.second / context.resources.displayMetrics.density
        val scope = CoroutineScope(Dispatchers.IO)
        val updater = ViewUpdater(emitter, scope)
        val source = if (config.preview) flowOf(SAMPLE) else tracker.ui
        scope.launch {
            source.collect { ui ->
                val views = glance.compose(context, DpSize.Unspecified) { ResupplyView(ui, heightDp) }
                updater.update(views.remoteViews)
            }
        }
        emitter.setCancellable {
            Timber.d("stop resupply view")
            updater.close()
            scope.cancel()
        }
    }

    private companion object {
        /** Shown in Karoo's page editor. */
        val SAMPLE = ResupplyUi.Ready(
            food = CategorySummary(
                "FOOD",
                SummaryLine("Pie Town 'Ohana' Cafe", "8.8 mi", "16:22", OpenState.CLOSED, "CLOSED", "opens Tue 07:00"),
                SummaryLine("Pie-O-Neer", "8.9 mi", "16:23", OpenState.TIGHT, "TIGHT", "till 17:00"),
            ),
            water = CategorySummary(
                "WATER",
                SummaryLine("Toaster House", "9.1 mi", "16:25", OpenState.UNKNOWN, "?", "no hours"),
                null,
            ),
            pace = "9.6 mph avg",
            offRoute = false,
        )
    }
}
