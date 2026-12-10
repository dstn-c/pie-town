package pietown.core.hours

import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

// Calendar used below: 2027-06-14 is a Monday, 06-18 Friday, 06-19 Saturday, 06-20 Sunday.
class SimpleHoursEvaluatorTest {

    private val evaluator = SimpleHoursEvaluator()
    private val denver = ZoneId.of("America/Denver")

    private fun at(day: Int, hour: Int, minute: Int = 0): ZonedDateTime =
        ZonedDateTime.of(2027, 6, day, hour, minute, 0, 0, denver)

    @Test
    fun twentyFourSeven() {
        assertEquals(true, evaluator.isOpen("24/7", at(14, 3)))
        assertEquals(true, evaluator.isOpen("24/7", at(20, 23, 59)))
        assertNull(evaluator.nextChange("24/7", at(14, 3)))
    }

    @Test
    fun additionalRulesAddHours() {
        // 2027-06-15 is a Tuesday: lunch from the first rule, dinner from the second.
        val hours = "Tu-Fr 11:00-14:00, Tu-Sa 17:00-21:00"
        assertEquals(true, evaluator.isOpen(hours, at(15, 12)))
        assertEquals(false, evaluator.isOpen(hours, at(15, 15)))
        assertEquals(true, evaluator.isOpen(hours, at(15, 18)))
        assertEquals(false, evaluator.isOpen(hours, at(19, 12))) // Saturday: dinner only
        assertEquals(true, evaluator.isOpen(hours, at(19, 18)))
        assertEquals(false, evaluator.isOpen("Mo closed, Tu-Su 11:00-21:00", at(14, 12)))
        assertEquals(true, evaluator.isOpen("Mo closed, Tu-Su 11:00-21:00", at(15, 12)))
    }

    @Test
    fun publicHolidaysAreSkipped() {
        assertEquals(true, evaluator.isOpen("Mo-Fr 08:00-17:00; PH off", at(14, 9)))
        assertEquals(false, evaluator.isOpen("Mo-Fr 08:00-17:00; PH off", at(19, 9)))
        assertEquals(true, evaluator.isOpen("PH,Mo-Su 07:30-15:30", at(19, 9)))
        assertEquals(true, evaluator.isOpen("Mo-Sa 07:30-20:00; Su 08:00-19:00; PH unknown", at(20, 9)))
        assertEquals(true, evaluator.isOpen("00:00-24:00 open", at(20, 3)))
        assertEquals(false, evaluator.isOpen("We-Su 10:00-15:00; Mo-Tu Off", at(14, 12)))
    }

    @Test
    fun everyDaySameHours() {
        val hours = "Mo-Su 08:00-20:00"
        assertEquals(false, evaluator.isOpen(hours, at(14, 7, 59)))
        assertEquals(true, evaluator.isOpen(hours, at(14, 8, 0)))
        assertEquals(true, evaluator.isOpen(hours, at(14, 19, 59)))
        assertEquals(false, evaluator.isOpen(hours, at(14, 20, 0)))
        assertEquals(at(14, 20), evaluator.nextChange(hours, at(14, 10)))
        assertEquals(at(15, 8), evaluator.nextChange(hours, at(14, 21)))
    }

    @Test
    fun noDaySelectorMeansEveryDay() {
        assertEquals(true, evaluator.isOpen("08:00-20:00", at(20, 12)))
        assertEquals(false, evaluator.isOpen("08:00-20:00", at(20, 21)))
    }

    @Test
    fun weekdayAndSaturdayRulesLeaveSundayClosed() {
        val hours = "Mo-Fr 07:00-19:00; Sa 08:00-14:00"
        assertEquals(true, evaluator.isOpen(hours, at(18, 18)))
        assertEquals(true, evaluator.isOpen(hours, at(19, 13)))
        assertEquals(false, evaluator.isOpen(hours, at(19, 15)))
        assertEquals(false, evaluator.isOpen(hours, at(20, 10)))
        // Saturday afternoon -> next opening is Monday 07:00.
        assertEquals(at(21, 7), evaluator.nextChange(hours, at(19, 15)))
    }

    @Test
    fun offAndClosedDaysOverrideEarlierRules() {
        assertEquals(false, evaluator.isOpen("Mo-Su 06:00-22:00; Su off", at(20, 10)))
        assertEquals(true, evaluator.isOpen("Mo-Su 06:00-22:00; Su off", at(19, 10)))
        assertEquals(false, evaluator.isOpen("Mo-Sa 08:00-18:00; Su closed", at(20, 10)))
        assertEquals(false, evaluator.isOpen("off", at(14, 12)))
    }

    @Test
    fun dayListsAndWrappingRanges() {
        assertEquals(true, evaluator.isOpen("Mo,We,Fr 09:00-17:00", at(18, 10)))
        assertEquals(false, evaluator.isOpen("Mo,We,Fr 09:00-17:00", at(15, 10)))
        // Fr-Mo wraps over the weekend.
        assertEquals(true, evaluator.isOpen("Fr-Mo 09:00-17:00", at(20, 10)))
        assertEquals(true, evaluator.isOpen("Fr-Mo 09:00-17:00", at(14, 10)))
        assertEquals(false, evaluator.isOpen("Fr-Mo 09:00-17:00", at(15, 10)))
    }

    @Test
    fun severalSpansPerDayIncludingSpacesAfterComma() {
        for (hours in listOf("Mo-Fr 07:00-12:00,13:00-19:00", "Mo-Fr 07:00-12:00, 13:00-19:00")) {
            assertEquals(true, evaluator.isOpen(hours, at(14, 11)))
            assertEquals(false, evaluator.isOpen(hours, at(14, 12, 30)))
            assertEquals(true, evaluator.isOpen(hours, at(14, 13)))
            assertEquals(at(14, 13), evaluator.nextChange(hours, at(14, 12, 30)))
        }
    }

    @Test
    fun rangePastMidnightSpillsIntoNextMorning() {
        val hours = "Fr-Sa 18:00-02:00"
        assertEquals(false, evaluator.isOpen(hours, at(18, 1)))     // Fri 01:00: Thursday not listed
        assertEquals(true, evaluator.isOpen(hours, at(18, 23)))     // Fri 23:00
        assertEquals(true, evaluator.isOpen(hours, at(19, 1, 30)))  // Sat 01:30, Friday's spill
        assertEquals(false, evaluator.isOpen(hours, at(19, 3)))     // Sat 03:00
        assertEquals(true, evaluator.isOpen(hours, at(20, 1)))      // Sun 01:00, Saturday's spill
        assertEquals(false, evaluator.isOpen(hours, at(21, 1)))     // Mon 01:00
        assertEquals(at(19, 2), evaluator.nextChange(hours, at(18, 23)))
        assertEquals(at(19, 18), evaluator.nextChange(hours, at(19, 3)))
    }

    @Test
    fun extendedHourNotationPastMidnight() {
        val hours = "Mo-Su 18:00-26:00"
        assertEquals(true, evaluator.isOpen(hours, at(15, 1)))
        assertEquals(false, evaluator.isOpen(hours, at(15, 2)))
        assertEquals(at(15, 2), evaluator.nextChange(hours, at(15, 1)))
    }

    @Test
    fun contiguousDaysHaveNoChange() {
        assertEquals(true, evaluator.isOpen("Mo-Su 00:00-24:00", at(14, 0)))
        assertNull(evaluator.nextChange("Mo-Su 00:00-24:00", at(14, 12)))
    }

    @Test
    fun nextChangeKeepsTheCallersZone() {
        val phoenix = ZoneId.of("America/Phoenix")
        val start = ZonedDateTime.of(2027, 6, 14, 10, 0, 0, 0, phoenix)
        val change = evaluator.nextChange("Mo-Su 07:00-20:00", start)
        assertEquals(ZonedDateTime.of(2027, 6, 14, 20, 0, 0, 0, phoenix), change)
    }

    @Test
    fun unsupportedSyntaxIsUnknown() {
        val unsupported = listOf(
            "",
            "   ",
            "Jun-Aug Mo-Su 08:00-20:00",
            "Mo-Fr 08:00-17:00; SH off",
            "sunrise-sunset",
            "Mo-Su 08:00+",
            "Mo-Su 25:00-26:00",
            "Mo-Su 08:00-08:00",
            "Mo[1] 08:00-12:00",
            "Mo-Fr 08:00-17:00 \"call ahead\"",
            "open sometimes",
        )
        for (hours in unsupported) {
            assertNull(evaluator.isOpen(hours, at(14, 12)), "isOpen should be null for '$hours'")
            assertNull(evaluator.nextChange(hours, at(14, 12)), "nextChange should be null for '$hours'")
        }
    }

    @Test
    fun parseRejectsRulesThatOnlyHaveSemicolons() {
        assertNull(SimpleHoursEvaluator.parse(";;"))
        assertTrue(SimpleHoursEvaluator.parse("Mo-Su 08:00-20:00;") != null)
        assertFalse(SimpleHoursEvaluator.parse("Su off")!!.isOpenAt(at(20, 12).toLocalDateTime()))
    }
}
