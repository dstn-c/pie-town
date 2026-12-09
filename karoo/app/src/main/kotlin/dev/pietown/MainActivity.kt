package dev.pietown

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.concurrent.thread
import pietown.core.model.PoiCategory
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Status screen (opens from the Karoo app list): is a route file loaded, what's in it, and
 * where to push it. Plain Android views; nothing here needs a network.
 */
class MainActivity : Activity() {

    private lateinit var status: TextView
    private lateinit var updateLine: TextView
    private lateinit var check: Button
    private var shownRoute: Any? = null

    /** Polls the updater's status once a second while the screen is visible. */
    private val ticker = object : Runnable {
        override fun run() {
            showUpdate()
            // A finished download switches the route; reload the summary when it does.
            if (!loading && RouteStore.state.value !== shownRoute) load()
            updateLine.postDelayed(this, 1_000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (16 * resources.displayMetrics.density).toInt()
        status = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 16f
        }
        val reload = Button(this).apply {
            text = "Reload route file"
            setOnClickListener { load(force = true) }
        }
        updateLine = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 16f
            setPadding(0, pad, 0, pad / 2)
        }
        check = Button(this).apply {
            text = "Check for update"
            setOnClickListener {
                lastRequestMs = System.currentTimeMillis()
                RouteUpdater.requestCheck()
                updateLine.text = "Updates: starting a check…"
                isEnabled = false
            }
        }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(TextView(context).apply {
                text = "Pie Town"
                textSize = 24f
                setTextColor(Color.WHITE)
                gravity = Gravity.START
            })
            addView(status)
            addView(updateLine)
            addView(reload)
            addView(check)
        }
        setContentView(ScrollView(this).apply {
            setBackgroundColor(Color.rgb(0x14, 0x19, 0x1D))
            addView(column)
        })
    }

    override fun onResume() {
        super.onResume()
        load()
        updateLine.post(ticker)
    }

    override fun onPause() {
        updateLine.removeCallbacks(ticker)
        super.onPause()
    }

    private fun showUpdate() {
        val u = RouteUpdater.status.value
        val time = u.at?.let { " · " + DateTimeFormatter.ofPattern("HH:mm:ss").withZone(ZoneId.systemDefault()).format(it) } ?: ""
        updateLine.text = "Updates: " + u.message + if (u.busy) "" else time
        // Re-enable once the requested check has finished (or never started).
        if (!u.busy && !check.isEnabled && u.at != null && u.at.toEpochMilli() > lastRequestMs) check.isEnabled = true
        if (!check.isEnabled && System.currentTimeMillis() - lastRequestMs > 120_000) check.isEnabled = true
    }

    private var lastRequestMs = 0L

    private var loading = false

    private fun load(force: Boolean = false) {
        loading = true
        if (shownRoute == null || force) status.text = "Reading route file…"
        thread {
            RouteStore.refresh(applicationContext, force)
            val state = RouteStore.state.value
            val text = describe(state)
            runOnUiThread {
                status.text = text
                shownRoute = state
                loading = false
            }
        }
    }

    private fun describe(s: RouteState): String = when (s) {
        is RouteState.Missing -> """
            |
            |No route file yet.
            |
            |From a computer with the Karoo on USB:
            |
            |adb push tour-divide-2027.json ${s.path}
            |
            |Then tap Reload.
        """.trimMargin()
        is RouteState.Failed -> "\nCouldn't read ${s.path}:\n\n${s.message}"
        is RouteState.Loaded -> {
            val d = s.route.data
            val counts = d.pois.groupingBy { it.category }.eachCount()
            val window = s.route.hoursWindow?.let {
                val f = DateTimeFormatter.ofPattern("MMM d").withZone(ZoneOffset.UTC)
                "${f.format(Instant.ofEpochSecond(it.startMinute * 60))} – ${f.format(Instant.ofEpochSecond(it.endMinute * 60))}"
            } ?: "none (all hours show as unknown)"
            """
            |
            |Route: ${d.routeId} (v${d.version})
            |Built: ${d.generatedAt}
            |
            |Food ${counts[PoiCategory.FOOD] ?: 0} · Water ${counts[PoiCategory.WATER] ?: 0} · Lodging ${counts[PoiCategory.LODGING] ?: 0} · Bike ${counts[PoiCategory.BIKE_SHOP] ?: 0}
            |With hours: ${s.route.hours.size}
            |Hours window: $window
            |Update URL: ${s.route.updateUrl ?: "none (set with prep --update-base)"}
            |
            |Add the Resupply field to a ride page, then navigate this same route on the Karoo.
            |
            |File: ${s.path}
            """.trimMargin()
        }
    }
}
