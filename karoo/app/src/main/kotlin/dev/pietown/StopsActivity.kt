package dev.pietown

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import io.hammerhead.karooext.KarooSystemService
import io.hammerhead.karooext.models.LaunchPinDrop
import io.hammerhead.karooext.models.Symbol
import pietown.core.status.AheadLine

/**
 * Stops ahead, one button each. A tap opens the Karoo's own pin screen for that stop, where the
 * rider can choose "Navigate to" (LaunchPinDrop, karoo-ext 1.1.3+). Opens from the status
 * screen, or by tapping the Stops ahead field.
 *
 * Navigating to a stop replaces the route on the Karoo; riders select their route again after.
 */
class StopsActivity : Activity() {
    private lateinit var karoo: KarooSystemService
    private lateinit var list: LinearLayout
    private lateinit var header: TextView
    private var shownIds: List<String>? = null

    private val ticker = object : Runnable {
        override fun run() {
            refresh()
            list.postDelayed(this, 5_000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        karoo = KarooSystemService(this)
        karoo.connect { }
        val pad = (12 * resources.displayMetrics.density).toInt()
        header = TextView(this).apply { setTextColor(Color.WHITE); textSize = 14f; setPadding(0, 0, 0, pad / 2) }
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(TextView(context).apply { text = "Stops ahead"; textSize = 22f; setTextColor(Color.WHITE); gravity = Gravity.START })
            addView(header)
            addView(list)
        }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.rgb(0x14, 0x19, 0x1d)); addView(column) })
    }

    override fun onResume() {
        super.onResume()
        shownIds = null
        list.post(ticker)
    }

    override fun onPause() {
        list.removeCallbacks(ticker)
        super.onPause()
    }

    override fun onDestroy() {
        karoo.disconnect()
        super.onDestroy()
    }

    private fun refresh() {
        val stops = ResupplyTracker.lastAhead
        header.text = if (stops.isEmpty()) "No stops yet: start navigating a route." else
            "Tap a stop to open it on the Karoo map, then choose Navigate to. Navigating to a stop replaces your route; select the route again afterwards."
        val ids = stops.map { it.poiId + it.eta + it.stateLabel }
        if (ids == shownIds) return
        shownIds = ids
        list.removeAllViews()
        for (s in stops) list.addView(button(s))
    }

    private fun button(s: AheadLine) = Button(this).apply {
        isAllCaps = false
        gravity = Gravity.START or Gravity.CENTER_VERTICAL
        text = "in ${s.inTime} · ${s.fullName}\n${listOf(s.kinds, s.distance, "ETA ${s.eta}", s.stateLabel, s.detail).filter { it.isNotEmpty() }.joinToString(" · ")}"
        setOnClickListener {
            val pin = Symbol.POI(id = "stop:${s.poiId}", lat = s.lat, lng = s.lon, name = s.fullName)
            if (!karoo.dispatch(LaunchPinDrop(pin))) text = "Karoo not connected yet, tap again"
        }
    }
}
