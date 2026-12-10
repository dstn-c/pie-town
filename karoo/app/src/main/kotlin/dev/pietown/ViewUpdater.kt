package dev.pietown

import android.os.DeadObjectException
import android.widget.RemoteViews
import io.hammerhead.karooext.internal.ViewEmitter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import timber.log.Timber

/**
 * Sends views to Karoo at most once a second, newest first (Karoo drops updates closer than
 * ~900 ms), and stops cleanly if Karoo goes away. Same approach as Effort Fields.
 */
class ViewUpdater(private val emitter: ViewEmitter, scope: CoroutineScope) {
    private val views = Channel<RemoteViews>(Channel.CONFLATED)

    private val job: Job = scope.launch {
        for (view in views) {
            try {
                emitter.updateView(view)
            } catch (e: DeadObjectException) {
                Timber.w(e, "Karoo is no longer available; stopping view updates")
                emitter.cancel()
                return@launch
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Timber.w(e, "Couldn't update view")
            }
            delay(1_000L)
        }
    }

    fun update(view: RemoteViews) {
        views.trySend(view)
    }

    fun close() {
        views.close()
        job.cancel()
    }
}
