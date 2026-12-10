package dev.pietown

import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.extension.KarooExtension
import io.hammerhead.karooext.internal.Emitter
import io.hammerhead.karooext.models.MapEffect
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import timber.log.Timber

class PieTownExtension : KarooExtension("pietown", "0.1.0") {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var karoo: KarooSystemService
    private lateinit var tracker: ResupplyTracker
    private lateinit var updater: RouteUpdater

    // Read by the base class after the service is bound (i.e. after onCreate).
    override val types by lazy {
        listOf(
            ResupplyDataType(tracker, extension),
            ResupplyDataType(tracker, extension, ResupplyDataType.STOPS_AHEAD),
        )
    }

    override fun onCreate() {
        super.onCreate()
        if (Timber.treeCount == 0) Timber.plant(Timber.DebugTree())
        karoo = KarooSystemService(this)
        tracker = ResupplyTracker(applicationContext, karoo, scope)
        scope.launch { RouteStore.refresh(applicationContext) }
        NavigatedStops.start(applicationContext, karoo, scope)
        tracker.start()
        updater = RouteUpdater(applicationContext, karoo, scope)
        updater.start()
        karoo.connect { connected -> Timber.i("Karoo connected=$connected") }
    }

    /** Stop pins and detour lines on the Karoo map (extension_info mapLayer="true"). */
    override fun startMap(emitter: Emitter<MapEffect>) {
        StopsMapLayer(tracker.ui, scope).start(emitter)
    }

    override fun onDestroy() {
        tracker.stop()
        NavigatedStops.stop()
        updater.stop()
        scope.cancel()
        karoo.disconnect()
        super.onDestroy()
    }
}
