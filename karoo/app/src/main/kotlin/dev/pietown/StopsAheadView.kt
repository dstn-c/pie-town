package dev.pietown

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import pietown.core.status.AheadLine
import pietown.core.status.OpenState

private val BG = Color(0xFF14191D)
private val TEXT = Color(0xFFFFFFFF)
private val DIM = Color(0xB3FFFFFF)

private fun color(s: OpenState) = when (s) {
    OpenState.OPEN -> Color(0xFF2E9D52)
    OpenState.TIGHT -> Color(0xFFE0A800)
    OpenState.CLOSED -> Color(0xFFD32F2F)
    OpenState.UNKNOWN -> Color(0xFF5F6B73)
}

private fun style(sp: Float, color: Color = TEXT, bold: Boolean = false) =
    TextStyle(color = ColorProvider(color), fontSize = sp.sp, fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal)

/** Height of one two-line row and one one-line row, in dp (with spacing). */
private const val ROW_DP = 42f
private const val ROW_COMPACT_DP = 24f

/**
 * Stops ahead field: the next stops of every kind in route order, as many as fit, each with
 * how long until you get there ("in 3h 20m"), so riders can plan beyond the next food and water.
 * Two-line rows when at least three fit, else one line per stop.
 */
@Composable
fun StopsAheadView(ui: ResupplyUi, heightDp: Float) {
    Box(
        // Tap the field to open the Stops ahead screen (pick one, then Navigate to).
        modifier = GlanceModifier.fillMaxSize().background(BG).padding(horizontal = 6.dp, vertical = 4.dp)
            .clickable(actionStartActivity<StopsActivity>()),
        contentAlignment = Alignment.TopStart,
    ) {
        when (ui) {
            is ResupplyUi.NoRouteFile -> Column {
                Text("Stops ahead", style = style(16f, bold = true), maxLines = 1)
                Text(ui.reason, style = style(14f), maxLines = 2)
            }
            is ResupplyUi.NotNavigating -> Column {
                Text("Stops ahead", style = style(16f, bold = true), maxLines = 1)
                Text("Start navigating a route", style = style(14f), maxLines = 2)
            }
            is ResupplyUi.Ready -> {
                val usable = heightDp - 8f
                val twoLine = usable / ROW_DP >= 3f
                val rows = (usable / (if (twoLine) ROW_DP else ROW_COMPACT_DP)).toInt().coerceAtLeast(1)
                Column(modifier = GlanceModifier.fillMaxWidth()) {
                    if (ui.ahead.isEmpty()) Text("No stops ahead on this route", style = style(14f, DIM), maxLines = 1)
                    ui.ahead.take(rows).forEachIndexed { i, l ->
                        if (i > 0) Spacer(GlanceModifier.height(if (twoLine) 4.dp else 2.dp))
                        Stop(l, twoLine)
                    }
                }
            }
        }
    }
}

@Composable
private fun Stop(l: AheadLine, twoLine: Boolean) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = GlanceModifier.background(color(l.state)).padding(horizontal = 4.dp, vertical = 1.dp)) {
            Text(l.stateLabel, style = style(12f, bold = true), maxLines = 1)
        }
        Spacer(GlanceModifier.width(5.dp))
        if (twoLine) {
            Column(modifier = GlanceModifier.defaultWeight()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("in ${l.inTime}", style = style(16f, bold = true), maxLines = 1)
                    Spacer(GlanceModifier.width(6.dp))
                    Text(l.name, style = style(16f), maxLines = 1)
                }
                val detail = listOf(l.kinds, l.distance, l.eta, l.detail).filter { it.isNotEmpty() }.joinToString(" · ")
                Text(detail, style = style(13f, DIM), maxLines = 1)
            }
        } else {
            Text("${l.inTime}  ${l.name}", style = style(14f, bold = true), maxLines = 1, modifier = GlanceModifier.defaultWeight())
            Text(" ${l.distance}", style = style(13f, DIM), maxLines = 1)
        }
    }
}
