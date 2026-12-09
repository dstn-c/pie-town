package dev.pietown

import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.extension.KarooExtension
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

    // Read by the base class after the service is bound (i.e. after onCreate).
    override val types by lazy {
        listOf(ResupplyDataType(tracker, extension))
    }

    override fun onCreate() {
        super.onCreate()
        if (Timber.treeCount == 0) Timber.plant(Timber.DebugTree())
        karoo = KarooSystemService(this)
        tracker = ResupplyTracker(applicationContext, karoo, scope)
        scope.launch { RouteStore.refresh(applicationContext) }
        tracker.start()
        karoo.connect { connected -> Timber.i("Karoo connected=$connected") }
    }

    override fun onDestroy() {
        tracker.stop()
        scope.cancel()
        karoo.disconnect()
        super.onDestroy()
    }
}
