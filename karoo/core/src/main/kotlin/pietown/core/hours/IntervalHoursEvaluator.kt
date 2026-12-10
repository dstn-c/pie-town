package pietown.core.hours

import java.time.Instant
import java.time.ZonedDateTime

/** Half-open range [startMinute, endMinute) in UTC epoch minutes (minutes since 1970-01-01T00:00Z). */
data class MinuteInterval(val startMinute: Long, val endMinute: Long) {
    init {
        require(endMinute > startMinute) { "empty interval: $startMinute..$endMinute" }
    }
}

/**
 * One POI's opening hours, precomputed by the prep tool for a race date window
 * (proposal in docs/research/karoo-side.md, PR #16): no `opening_hours` parsing on the device.
 *
 * - [windowStartMinute]..[windowEndMinute] (half-open, UTC epoch minutes) is the span the
 *   prep tool expanded. Outside it the answer is unknown.
 * - [open] are the open intervals. Touching or overlapping ones are merged, so every interval
 *   end is a real closing time.
 * - [unknown] are spans the prep tool could not resolve (e.g. holidays, "call ahead").
 *   They win over [open].
 *
 * Lookups use binary search; the lists are sorted once at construction.
 * Time zones were already applied by the prep tool, so evaluation is zone-free.
 */
class HoursIntervals(
    val windowStartMinute: Long,
    val windowEndMinute: Long,
    openIntervals: List<MinuteInterval>,
    unknownIntervals: List<MinuteInterval> = emptyList(),
) {
    val open: List<MinuteInterval> = mergeSorted(openIntervals)
    val unknown: List<MinuteInterval> = mergeSorted(unknownIntervals)

    init {
        require(windowEndMinute > windowStartMinute) { "empty window" }
    }

    /** True/false at [at]; null outside the window or inside an unknown span. */
    fun isOpen(at: Instant): Boolean? = isOpenAtMinute(epochMinute(at))

    /**
     * The next time the state flips after [at], or null if the state is unknown at [at],
     * no flip happens inside the window, or an unknown span starts before the flip.
     */
    fun nextChange(at: Instant): Instant? {
        val minute = epochMinute(at)
        val isOpenNow = isOpenAtMinute(minute) ?: return null

        val boundary: Long
        if (isOpenNow) {
            boundary = open[lastStartingAtOrBefore(open, minute)].endMinute
        } else {
            val next = lastStartingAtOrBefore(open, minute) + 1
            if (next >= open.size) return null
            boundary = open[next].startMinute
        }
        if (boundary >= windowEndMinute) return null

        // An unknown span beginning after now and no later than the boundary hides the flip.
        val u = lastStartingAtOrBefore(unknown, boundary)
        if (u >= 0 && unknown[u].endMinute > minute) return null

        return Instant.ofEpochSecond(boundary * 60)
    }

    private fun isOpenAtMinute(minute: Long): Boolean? {
        if (minute < windowStartMinute || minute >= windowEndMinute) return null
        if (contains(unknown, minute)) return null
        return contains(open, minute)
    }

    companion object {
        fun epochMinute(at: Instant): Long = Math.floorDiv(at.epochSecond, 60L)

        private fun contains(intervals: List<MinuteInterval>, minute: Long): Boolean {
            val i = lastStartingAtOrBefore(intervals, minute)
            return i >= 0 && minute < intervals[i].endMinute
        }

        /** Index of the last interval whose start is <= [minute], or -1. [intervals] must be sorted. */
        private fun lastStartingAtOrBefore(intervals: List<MinuteInterval>, minute: Long): Int {
            var low = 0
            var high = intervals.size - 1
            var result = -1
            while (low <= high) {
                val mid = (low + high) ushr 1
                if (intervals[mid].startMinute <= minute) {
                    result = mid
                    low = mid + 1
                } else {
                    high = mid - 1
                }
            }
            return result
        }

        private fun mergeSorted(intervals: List<MinuteInterval>): List<MinuteInterval> {
            val sorted = intervals.sortedBy { it.startMinute }
            val result = mutableListOf<MinuteInterval>()
            for (interval in sorted) {
                val last = result.lastOrNull()
                if (last != null && interval.startMinute <= last.endMinute) {
                    if (interval.endMinute > last.endMinute) {
                        result[result.size - 1] = MinuteInterval(last.startMinute, interval.endMinute)
                    }
                } else {
                    result.add(interval)
                }
            }
            return result
        }
    }
}

/**
 * [HoursEvaluator] backed by precomputed [HoursIntervals] (the proposed on-device format).
 *
 * The `hours` argument is treated as an opaque **key** (for example the POI id) and looked up
 * with [lookup]; this keeps the evaluator independent of whatever JSON field ends up holding
 * the intervals. Pair it with `StatusEvaluator(..., hoursKey = { it.id })`.
 * An unknown key gives null (Unknown).
 */
class IntervalHoursEvaluator(private val lookup: (String) -> HoursIntervals?) : HoursEvaluator {

    constructor(byKey: Map<String, HoursIntervals>) : this({ key: String -> byKey[key] })

    override fun isOpen(hours: String, at: ZonedDateTime): Boolean? =
        lookup(hours)?.isOpen(at.toInstant())

    override fun nextChange(hours: String, at: ZonedDateTime): ZonedDateTime? {
        val intervals = lookup(hours) ?: return null
        val change = intervals.nextChange(at.toInstant()) ?: return null
        return change.atZone(at.zone)
    }
}
