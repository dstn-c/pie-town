package dev.pietown

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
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
import pietown.core.status.CategorySummary
import pietown.core.status.OpenState
import pietown.core.status.SummaryLine

private val BG = Color(0xFF14191D)
private val TEXT = Color(0xFFFFFFFF)
private val DIM = Color(0xB3FFFFFF)
private val OPEN = Color(0xFF2E9D52)
private val TIGHT = Color(0xFFE0A800)
private val CLOSED = Color(0xFFD32F2F)
private val UNKNOWN = Color(0xFF5F6B73)

private fun stateColor(s: OpenState) = when (s) {
    OpenState.OPEN -> OPEN
    OpenState.TIGHT -> TIGHT
    OpenState.CLOSED -> CLOSED
    OpenState.UNKNOWN -> UNKNOWN
}

private fun style(sp: Float, color: Color = TEXT, bold: Boolean = false) =
    TextStyle(color = ColorProvider(color), fontSize = sp.sp, fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal)

/**
 * Resupply field. Per category: the nearest stop (name, distance, ETA, state) and, when that
 * one won't be open, the next one that will. [heightDp] picks a compact layout for short fields.
 */
@Composable
fun ResupplyView(ui: ResupplyUi, heightDp: Float) {
    Box(
        modifier = GlanceModifier.fillMaxSize().background(BG).padding(horizontal = 6.dp, vertical = 4.dp),
        contentAlignment = Alignment.TopStart,
    ) {
        when (ui) {
            is ResupplyUi.NoRouteFile -> Message("Pie Town", ui.reason, "Open the Pie Town app for setup")
            is ResupplyUi.NotNavigating -> Message("Pie Town", ui.routeId, "Start navigating the route")
            is ResupplyUi.Ready -> {
                val compact = heightDp < 150f
                Column(modifier = GlanceModifier.fillMaxWidth()) {
                    Category(ui.food, compact)
                    Spacer(GlanceModifier.height(if (compact) 2.dp else 6.dp))
                    Category(ui.water, compact)
                    if (!compact) {
                        Spacer(GlanceModifier.height(4.dp))
                        Text(
                            (if (ui.offRoute) "OFF ROUTE · " else "") + ui.pace,
                            style = style(12f, if (ui.offRoute) TIGHT else DIM),
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Message(title: String, line1: String, line2: String) {
    Column {
        Text(title, style = style(16f, bold = true), maxLines = 1)
        Text(line1, style = style(14f), maxLines = 2)
        Text(line2, style = style(12f, DIM), maxLines = 2)
    }
}

@Composable
private fun Category(c: CategorySummary, compact: Boolean) {
    val nearest = c.nearest
    if (nearest == null) {
        Text("${c.label}  none ahead", style = style(14f, DIM), maxLines = 1)
        return
    }
    StopRow(c.label, nearest, compact, primary = true)
    val next = c.nextOpen
    if (next != null && !compact) StopRow("→", next, compact = false, primary = false)
}

@Composable
private fun StopRow(label: String, l: SummaryLine, compact: Boolean, primary: Boolean) {
    val big = if (compact) 15f else if (primary) 18f else 15f
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = GlanceModifier.background(stateColor(l.state)).padding(horizontal = 4.dp, vertical = 1.dp),
        ) {
            Text(l.stateLabel, style = style(12f, bold = true), maxLines = 1)
        }
        Spacer(GlanceModifier.width(5.dp))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Text(
                "$label ${l.name}",
                style = style(big, if (primary) TEXT else DIM, bold = primary),
                maxLines = 1,
            )
            if (!compact) {
                val detail = listOf(l.distance, "ETA ${l.eta}", l.detail).filter { it.isNotEmpty() }.joinToString(" · ")
                Text(detail, style = style(13f, DIM), maxLines = 1)
            }
        }
        if (compact) {
            Text("${l.distance} ${l.eta}", style = style(13f, DIM), maxLines = 1)
        }
    }
}
