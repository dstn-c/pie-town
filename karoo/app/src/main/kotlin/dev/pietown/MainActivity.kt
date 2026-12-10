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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.concurrent.thread
import pietown.core.io.Catalog
import pietown.core.io.CatalogRoute
import pietown.core.model.PoiCategory
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Status screen (opens from the Karoo app list): the active route, update status, and a
 * route picker fed by the server's catalog. Plain Android views. Riding never needs any of
 * this to be online; picking or updating a route does (Wi-Fi or the phone).
 */
class MainActivity : Activity() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var karoo: KarooSystemService
    private lateinit var catalogBox: LinearLayout
    private lateinit var catalogLine: TextView
    private lateinit var choose: Button

    private lateinit var status: TextView
    private lateinit var updateLine: TextView
    private lateinit var lineInfo: TextView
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
        lineInfo = TextView(this).apply {
            setTextColor(Color.rgb(0x9a, 0xa7, 0xaf))
            textSize = 14f
            setPadding(0, 0, 0, pad / 2)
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
        catalogLine = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 16f
            setPadding(0, pad, 0, pad / 2)
        }
        catalogBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val stopsButton = Button(this).apply {
            text = "Stops ahead (navigate to one)"
            setOnClickListener { startActivity(android.content.Intent(this@MainActivity, StopsActivity::class.java)) }
        }
        val regionsButton = Button(this).apply {
            text = "Regions (download before a trip)"
            setOnClickListener { startActivity(android.content.Intent(this@MainActivity, RegionsActivity::class.java)) }
        }
        choose = Button(this).apply {
            text = "Choose a route"
            setOnClickListener { showCatalog() }
        }
        val credit = TextView(this).apply {
            text = "Stop data © OpenStreetMap contributors (ODbL), plus Pie Town edits."
            setTextColor(Color.rgb(0x9a, 0xa7, 0xaf))
            textSize = 13f
            setPadding(0, pad, 0, 0)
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
            addView(lineInfo)
            addView(stopsButton)
            addView(regionsButton)
            addView(reload)
            addView(check)
            addView(catalogLine)
            addView(choose)
            addView(catalogBox)
            addView(credit)
        }
        setContentView(ScrollView(this).apply {
            setBackgroundColor(Color.rgb(0x14, 0x19, 0x1D))
            addView(column)
        })
        karoo = KarooSystemService(this)
        karoo.connect { }
    }

    override fun onDestroy() {
        scope.cancel()
        karoo.disconnect()
        super.onDestroy()
    }

    /** The catalog lives on the same server as the active route (or the default server). */
    private fun catalogUrl(): String =
        (RouteStore.state.value as? RouteState.Loaded)?.route?.updateUrl?.let { Catalog.urlFor(it) }
            ?: RouteDownloader.DEFAULT_CATALOG

    private fun showCatalog() {
        choose.isEnabled = false
        catalogLine.text = "Loading routes…"
        catalogBox.removeAllViews()
        scope.launch {
            try {
                val routes = withContext(Dispatchers.IO) { RouteDownloader.catalog(karoo, catalogUrl()) }
                catalogLine.text = if (routes.isEmpty()) "No routes published yet." else "Routes (tap to download and follow):"
                val active = (RouteStore.state.value as? RouteState.Loaded)?.route?.data?.routeId
                for (r in routes) catalogBox.addView(routeButton(r, r.id == active))
            } catch (e: Exception) {
                catalogLine.text = "Couldn't load routes: ${e.message}. Needs Wi-Fi or the phone (Companion app)."
            } finally {
                choose.isEnabled = true
            }
        }
    }

    private fun routeButton(r: CatalogRoute, active: Boolean) = Button(this).apply {
        val size = if (r.bytes >= 1024 * 1024) "%.1f MB".format(r.bytes / 1048576.0) else "${(r.bytes + 1023) / 1024} KB"
        val miles = r.lastStopMile?.let { " · to mi $it" } ?: ""
        val by = r.addedBy?.let { " · by $it" } ?: ""
        text = (if (active) "✓ " else "") + "${r.name}\n${r.stops} stops$miles · v${r.version} · $size$by"
        isAllCaps = false
        setOnClickListener { install(r) }
    }

    private fun install(r: CatalogRoute) {
        for (i in 0 until catalogBox.childCount) catalogBox.getChildAt(i).isEnabled = false
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val manifest = RouteDownloader.manifest(karoo, r.updateUrl)
                    RouteDownloader.install(applicationContext, karoo, r.updateUrl, manifest) { line ->
                        runOnUiThread { catalogLine.text = line }
                    }
                }
                catalogLine.text = "Now following ${r.name}. Updates come automatically."
                catalogBox.removeAllViews()
                load(force = true)
            } catch (e: Exception) {
                catalogLine.text = "Download failed: ${e.message}. Your current route is unchanged."
                for (i in 0 until catalogBox.childCount) catalogBox.getChildAt(i).isEnabled = true
            }
        }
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

    private fun positionLine(): String {
        val p = ResupplyTracker.position ?: return "Position: not yet"
        fun km(m: Double?) = m?.let { "%.1f km".format(it / 1000) } ?: "–"
        val way = if (p.rejoinPathM != null || p.rejoinAlongM != null) "way back ${km(p.rejoinPathM)} (Karoo ${km(p.rejoinAlongM)})" else "no way back"
        val from = p.countFromM?.let { " · counting from ${km(it)} + ${km(p.extraM)}" } ?: ""
        return "Position: ${km(p.toGoM)} to go of ${km(p.routeM)} · on route ${p.onRoute ?: "?"} · $way$from"
    }

    private fun showLine() {
        val i = NavigatedLine.info.value
        lineInfo.text = if (i == null) "Navigated route: none received" else {
            val t = DateTimeFormatter.ofPattern("HH:mm:ss").withZone(ZoneId.systemDefault()).format(i.at)
            val karoo = i.karooKm?.let { " (Karoo says %.1f km)".format(it) } ?: ""
            "Navigated route: ${i.name ?: "unnamed"}\n" +
                "%,d points · %.1f km%s%s\n".format(i.points, i.lineKm, karoo, if (i.reversed) " · reversed" else "") +
                "${i.squares} map squares · received $t (#${i.changes})"
        } + "\n" + positionLine() + "\n" + when (val st = NavigatedStops.state.value) {
            NavigatedStops.State.NoLine -> "Stops: waiting for a navigated route"
            is NavigatedStops.State.Finding -> "Stops: finding… ${st.done}/${st.total} squares"
            is NavigatedStops.State.Ready -> {
                val byCat = st.pois.groupingBy { it.category }.eachCount()
                "Stops: ${st.pois.size} (food ${byCat["food"] ?: 0}, water ${byCat["water"] ?: 0}, " +
                    "lodging ${byCat["lodging"] ?: 0}, bike ${byCat["bike"] ?: 0})" +
                    (if (st.missing > 0) " · ${st.missing} squares not downloaded" else "") +
                    (if (st.stale > 0) " · ${st.stale} out of date" else "") +
                    (st.fixes?.let { " · $it riders' fixes" } ?: " · riders' fixes not downloaded")
            }
        }
    }

    private fun showUpdate() {
        showLine()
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
            |No route yet. Tap "Choose a route" below (needs Wi-Fi or the phone with the Companion app).
            |
            |Developers can also push a file over USB:
            |adb push my-route.json ${s.path}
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
