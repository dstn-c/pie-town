package dev.pietown

// Flow helpers adapted from the karoo-ext sample app (Apache License 2.0, SRAM LLC).

import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.models.KarooEvent
import io.hammerhead.karooext.models.OnStreamState
import io.hammerhead.karooext.models.StreamState
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

/** Stream a Karoo data type (e.g. DataType.Type.SPEED) as a Flow. */
fun KarooSystemService.streamDataFlow(dataTypeId: String): Flow<StreamState> = callbackFlow {
    val listenerId = addConsumer(OnStreamState.StartStreaming(dataTypeId)) { event: OnStreamState ->
        trySendBlocking(event.state)
    }
    awaitClose { removeConsumer(listenerId) }
}

/** Listen to a Karoo system event (navigation state, user profile, ...) as a Flow. */
inline fun <reified T : KarooEvent> KarooSystemService.consumerFlow(): Flow<T> = callbackFlow {
    val listenerId = addConsumer<T> { trySend(it) }
    awaitClose { removeConsumer(listenerId) }
}

/** A value of a stream if it is currently producing data, else null. */
fun StreamState.value(field: String? = null): Double? {
    val dp = (this as? StreamState.Streaming)?.dataPoint ?: return null
    return if (field == null) dp.singleValue else dp.values[field]
}
