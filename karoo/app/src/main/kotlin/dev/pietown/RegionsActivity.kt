package dev.pietown

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import io.hammerhead.karooext.KarooSystemService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Regions (PLAN §5c step 4): download whole states or provinces before a trip, so any route
 * there finds its stops with no signal. Downloads run while this screen is open (it keeps the
 * screen on); squares already on the Karoo and still fresh are skipped, so "Update" is cheap.
 */
class RegionsActivity : Activity() {
    private lateinit var karoo: KarooSystemService
    private lateinit var list: LinearLayout
    private lateinit var header: TextView
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        karoo = KarooSystemService(this)
        karoo.connect { connected -> if (connected) scope.launch { load() } }
        val pad = (12 * resources.displayMetrics.density).toInt()
        header = TextView(this).apply {
            setTextColor(Color.WHITE); textSize = 14f; setPadding(0, 0, 0, pad / 2)
            text = "Loading regions…"
        }
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(TextView(context).apply { text = "Regions"; textSize = 22f; setTextColor(Color.WHITE); gravity = Gravity.START })
            addView(header)
            addView(list)
        }
        setContentView(ScrollView(this).apply { setBackgroundColor(Color.rgb(0x14, 0x19, 0x1d)); addView(column) })
    }

    override fun onDestroy() {
        scope.cancel()
        karoo.disconnect()
        super.onDestroy()
    }

    private suspend fun load() {
        val regions = NavigatedStops.regions(karoo, applicationContext)
        withContext(Dispatchers.Main) {
            if (regions == null) {
                header.text = "Couldn't get the list of regions. Connect your phone (Hammerhead Companion) or Wi-Fi and open this screen again."
                return@withContext
            }
            header.text = "Download the states you'll ride through while you have signal. Keep this screen open until it's done; Wi-Fi is fastest."
            list.removeAllViews()
            for (r in regions) list.addView(row(r))
        }
    }

    private fun row(r: NavigatedStops.Region): LinearLayout {
        val status = TextView(this).apply { setTextColor(Color.rgb(0x9a, 0xa7, 0xaf)); textSize = 13f }
        val button = Button(this).apply { isAllCaps = false }
        fun show() {
            val have = NavigatedStops.downloadedSquares(applicationContext, r)
            status.text = "%.1f MB · %d of %d squares on this Karoo".format(r.bytes / 1e6, have, r.squares.size)
            button.text = if (have == 0) "Download ${r.name}" else "Update ${r.name}"
        }
        show()
        button.setOnClickListener {
            if (job?.isActive == true) { status.text = "Another region is downloading; wait for it to finish."; return@setOnClickListener }
            button.isEnabled = false
            job = scope.launch {
                val failed = NavigatedStops.downloadRegion(karoo, applicationContext, r) { done, total ->
                    status.post { status.text = "Downloading ${r.name}: $done of $total…" }
                }
                withContext(Dispatchers.Main) {
                    show()
                    if (failed > 0) status.text = status.text.toString() + " · $failed couldn't be downloaded, try Update"
                    button.isEnabled = true
                }
            }
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 8, 0, 8)
            addView(button)
            addView(status)
        }
    }
}
