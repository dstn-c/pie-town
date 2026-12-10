package pietown.core.hours

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZonedDateTime

/**
 * STOPGAP / FALLBACK evaluator for the most common `opening_hours` forms. The proposed
 * on-device format is precomputed intervals ([IntervalHoursEvaluator], PR #16 research);
 * this class stays for tests, for route files without intervals, and as a fallback.
 * It deliberately returns null ("unknown") for anything it does not fully understand,
 * so callers show Unknown rather than a wrong answer.
 *
 * Supported:
 * - `24/7`
 * - `Mo-Su 08:00-20:00`, `08:00-20:00` (no day selector = every day)
 * - several rules separated by `;`: `Mo-Fr 07:00-19:00; Sa 08:00-14:00`
 *   (days not mentioned by any rule are closed)
 * - day lists and wrapping ranges: `Mo,We,Fr`, `Fr-Mo`
 * - several time spans: `Mo-Fr 07:00-12:00,13:00-19:00`
 * - closed days: `Su off`, `Su closed`, a bare `off`
 * - ranges past midnight: `Fr-Sa 18:00-02:00` or `Fr-Sa 18:00-26:00`
 * - additional rules joined by a comma: `Mo-Th 11:00-21:00, Fr-Sa 11:00-22:00` (they add hours)
 * - public holidays: `PH` is dropped from day lists and holiday-only rules (`PH off`) are skipped,
 *   since the device doesn't know the holidays; a trailing `open` is ignored
 *
 * Semantics: a later rule replaces the earlier intervals of every day it names (as in OSM).
 * A span past midnight belongs to the day it starts on and spills into the next morning;
 * the spill is kept even if a later rule overrides the next day.
 *
 * Not supported (returns null): months/dates/seasons, week numbers, `SH` school holidays,
 * sunrise/sunset, open ends (`+`), comments, `||` fallbacks, `Mo[1]`, and so on.
 */
class SimpleHoursEvaluator : HoursEvaluator {

    override fun isOpen(hours: String, at: ZonedDateTime): Boolean? {
        val schedule = parse(hours) ?: return null
        return schedule.isOpenAt(at.toLocalDateTime())
    }

    override fun nextChange(hours: String, at: ZonedDateTime): ZonedDateTime? {
        val schedule = parse(hours) ?: return null
        val current = schedule.isOpenAt(at.toLocalDateTime())
        val candidates = schedule.boundaries(at.toLocalDate(), SEARCH_DAYS)
        for (candidate in candidates) {
            // ZonedDateTime.of moves a time inside a DST gap forward; that is fine here.
            val zoned = ZonedDateTime.of(candidate, at.zone)
            if (!zoned.isAfter(at)) continue
            if (schedule.isOpenAt(zoned.toLocalDateTime()) != current) return zoned
        }
        return null
    }

    companion object {
        private const val SEARCH_DAYS = 8
        private val DAY_NAMES = listOf("Mo", "Tu", "We", "Th", "Fr", "Sa", "Su")
        private val SPAN_REGEX = Regex("^(\\d{1,2}):(\\d{2})-(\\d{1,2}):(\\d{2})$")
        private val WHITESPACE = Regex("\\s+")
        private val COMMA_SPACES = Regex("\\s*,\\s*")
        private val DASH_SPACES = Regex("\\s*-\\s*")
        /** A comma after a time, then a day name: the start of an additional rule. */
        private val ADDITIONAL = Regex("(?<=\\d|off|closed)\\s*,\\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)\\b)")

        /** Parses [hours] into a weekly schedule, or null if any part is not understood. */
        internal fun parse(hours: String): WeekSchedule? {
            val text = hours.trim()
            if (text.isEmpty()) return null

            val days = MutableList(7) { emptyList<Interval>() }
            var sawRule = false
            for (rawRule in text.split(';')) {
                // "Tu-Fr 11:00-14:00, Tu-Sa 17:00-21:00": after the first, comma-joined rules add
                // to the days they name instead of replacing them (OSM "additional rules").
                val parts = rawRule.trim().split(ADDITIONAL)
                for ((j, rawPart) in parts.withIndex()) {
                    val rule = rawPart.trim()
                        .replace(COMMA_SPACES, ",")
                        .replace(DASH_SPACES, "-")
                    if (rule.isEmpty()) continue

                    var tokens = rule.split(WHITESPACE)
                    if (tokens.size > 1 && tokens.last() == "open") tokens = tokens.dropLast(1) // "00:00-24:00 open"
                    val dayIndexes: Set<Int>
                    val timePart: String
                    if (tokens.size == 1) {
                        dayIndexes = (0..6).toSet()
                        timePart = tokens[0]
                    } else if (tokens.size == 2) {
                        // Public holidays aren't known on the device: drop PH from day lists, and
                        // skip rules for holidays only ("PH off", "PH 08:00-12:00", "PH unknown").
                        val named = tokens[0].split(',').filter { it != "PH" }
                        if (named.isEmpty()) continue
                        dayIndexes = parseDays(named.joinToString(",")) ?: return null
                        timePart = tokens[1]
                    } else {
                        return null
                    }

                    val intervals = parseTimes(timePart) ?: return null
                    for (day in dayIndexes) {
                        days[day] = if (j == 0) intervals else days[day] + intervals
                    }
                    sawRule = true
                }
            }
            if (!sawRule) return null
            return WeekSchedule(days)
        }

        /** "Mo-Fr", "Sa", "Mo,We,Fr", "Fr-Mo" -> 0-based day indexes (Monday = 0). */
        private fun parseDays(token: String): Set<Int>? {
            val result = mutableSetOf<Int>()
            for (part in token.split(',')) {
                val ends = part.split('-')
                if (ends.size == 1) {
                    val day = DAY_NAMES.indexOf(ends[0])
                    if (day < 0) return null
                    result.add(day)
                } else if (ends.size == 2) {
                    val from = DAY_NAMES.indexOf(ends[0])
                    val to = DAY_NAMES.indexOf(ends[1])
                    if (from < 0 || to < 0) return null
                    var day = from
                    while (true) {
                        result.add(day)
                        if (day == to) break
                        day = (day + 1) % 7
                    }
                } else {
                    return null
                }
            }
            return result
        }

        /** "off" / "closed" -> empty; "24/7" -> whole day; "07:00-12:00,13:00-19:00" -> spans. */
        private fun parseTimes(token: String): List<Interval>? {
            if (token.equals("off", ignoreCase = true) || token.equals("closed", ignoreCase = true)) return emptyList()
            if (token == "24/7") return listOf(Interval(0, MINUTES_PER_DAY))

            val result = mutableListOf<Interval>()
            for (part in token.split(',')) {
                val match = SPAN_REGEX.matchEntire(part) ?: return null
                val startH = match.groupValues[1].toInt()
                val startM = match.groupValues[2].toInt()
                val endH = match.groupValues[3].toInt()
                val endM = match.groupValues[4].toInt()
                if (startH > 23 || startM > 59 || endH > 48 || endM > 59) return null

                val start = startH * 60 + startM
                var end = endH * 60 + endM
                if (end == start) return null
                if (end < start) end += MINUTES_PER_DAY // e.g. 18:00-02:00
                if (end - start > MINUTES_PER_DAY) return null
                result.add(Interval(start, end))
            }
            return result
        }
    }
}

internal const val MINUTES_PER_DAY = 24 * 60

/** Open from [startMin] (inclusive) to [endMin] (exclusive), minutes after local midnight. [endMin] may exceed 1440. */
internal data class Interval(val startMin: Int, val endMin: Int)

/** Seven lists of intervals, index 0 = Monday. */
internal class WeekSchedule(private val days: List<List<Interval>>) {

    fun isOpenAt(time: LocalDateTime): Boolean {
        val dayIndex = time.dayOfWeek.value - 1
        val minute = time.hour * 60 + time.minute
        for (interval in days[dayIndex]) {
            if (minute >= interval.startMin && minute < interval.endMin) return true
        }
        val previousDay = (dayIndex + 6) % 7
        for (interval in days[previousDay]) {
            if (interval.endMin > MINUTES_PER_DAY && minute < interval.endMin - MINUTES_PER_DAY) return true
        }
        return false
    }

    /** All interval start/end times from the day before [from] through [dayCount] days after it, sorted. */
    fun boundaries(from: LocalDate, dayCount: Int): List<LocalDateTime> {
        val result = mutableListOf<LocalDateTime>()
        var date = from.minusDays(1)
        val last = from.plusDays(dayCount.toLong())
        while (!date.isAfter(last)) {
            val midnight = date.atStartOfDay()
            for (interval in days[date.dayOfWeek.value - 1]) {
                result.add(midnight.plusMinutes(interval.startMin.toLong()))
                result.add(midnight.plusMinutes(interval.endMin.toLong()))
            }
            date = date.plusDays(1)
        }
        // LocalDateTime is Comparable<ChronoLocalDateTime<*>>, not Comparable<LocalDateTime>,
        // so the plain sort() extension does not apply; use an explicit comparator.
        result.sortWith(Comparator { a, b -> a.compareTo(b) })
        return result
    }
}
