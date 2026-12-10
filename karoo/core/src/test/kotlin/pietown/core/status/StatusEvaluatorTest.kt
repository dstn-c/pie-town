package pietown.core.status

import pietown.core.hours.SimpleHoursEvaluator
import pietown.core.model.HoursSource
import pietown.core.model.RoutePoi
import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

// June 2027: America/Denver, America/Boise, America/Edmonton = UTC-6 (MDT);
// America/Phoenix (no DST) and America/Los_Angeles (PDT) = UTC-7.
// 2027-06-14 is a Monday.
class StatusEvaluatorTest {

    private val denver = ZoneId.of("America/Denver")
    private val phoenix = ZoneId.of("America/Phoenix")
    private val boise = ZoneId.of("America/Boise")
    private val losAngeles = ZoneId.of("America/Los_Angeles")
    private val edmonton = ZoneId.of("America/Edmonton")

    private val evaluator = StatusEvaluator(SimpleHoursEvaluator())

    private fun poi(
        hours: String?,
        tz: ZoneId = denver,
        source: HoursSource = HoursSource.PHONE_CALL,
        verifiedAt: LocalDate? = LocalDate.of(2027, 6, 1),
    ) = RoutePoi(
        id = "osm:node/1",
        name = "Mercantile",
        category = "food",
        lat = 42.49,
        lon = -108.73,
        routeMile = 100.0,
        tz = tz,
        hours = hours,
        hoursSource = source,
        hoursVerifiedAt = verifiedAt,
    )

    @Test
    fun openWellBeforeClosing() {
        // 18:00 MDT
        val status = evaluator.evaluate(poi("Mo-Su 07:00-21:00"), Instant.parse("2027-06-15T00:00:00Z"))
        assertEquals(OpenState.OPEN, status.state)
        assertEquals(ZonedDateTime.of(2027, 6, 14, 21, 0, 0, 0, denver), status.closesAt)
        assertNull(status.opensAt)
        assertEquals(ConfidenceLevel.HIGH, status.confidence.level)
    }

    @Test
    fun tightWhenClosingWithinMargin() {
        val store = poi("Mo-Su 07:00-21:00")
        // 20:40 MDT: closes in 20 min
        assertEquals(OpenState.TIGHT, evaluator.evaluate(store, Instant.parse("2027-06-15T02:40:00Z")).state)
        // 20:30 MDT: exactly 30 min counts as tight
        assertEquals(OpenState.TIGHT, evaluator.evaluate(store, Instant.parse("2027-06-15T02:30:00Z")).state)
        // 20:29 MDT: 31 min
        assertEquals(OpenState.OPEN, evaluator.evaluate(store, Instant.parse("2027-06-15T02:29:00Z")).state)

        val cautious = StatusEvaluator(SimpleHoursEvaluator(), tightMargin = Duration.ofMinutes(90))
        // 20:00 MDT with a 90 min margin
        assertEquals(OpenState.TIGHT, cautious.evaluate(store, Instant.parse("2027-06-15T02:00:00Z")).state)
    }

    @Test
    fun closedReportsNextOpening() {
        // 21:30 MDT
        val status = evaluator.evaluate(poi("Mo-Su 07:00-21:00"), Instant.parse("2027-06-15T03:30:00Z"))
        assertEquals(OpenState.CLOSED, status.state)
        assertEquals(ZonedDateTime.of(2027, 6, 15, 7, 0, 0, 0, denver), status.opensAt)
        assertNull(status.closesAt)
    }

    @Test
    fun missingOrUnparseableHoursAreUnknown() {
        val eta = Instant.parse("2027-06-15T00:00:00Z")
        for (hours in listOf(null, "", "sunrise-sunset", "Jun-Sep Mo-Su 08:00-20:00")) {
            val status = evaluator.evaluate(poi(hours), eta)
            assertEquals(OpenState.UNKNOWN, status.state, "hours='$hours'")
            assertEquals(ConfidenceLevel.NONE, status.confidence.level)
        }
    }

    @Test
    fun hoursAreEvaluatedInThePoisZoneDenverVsPhoenix() {
        val eta = Instant.parse("2027-06-15T02:45:00Z") // 20:45 MDT, 19:45 MST
        val inPhoenix = evaluator.evaluate(poi("Mo-Su 07:00-20:00", tz = phoenix), eta)
        assertEquals(19, inPhoenix.etaLocal.hour)
        assertEquals(phoenix, inPhoenix.etaLocal.zone)
        assertEquals(OpenState.TIGHT, inPhoenix.state)

        val inDenver = evaluator.evaluate(poi("Mo-Su 07:00-20:00", tz = denver), eta)
        assertEquals(20, inDenver.etaLocal.hour)
        assertEquals(OpenState.CLOSED, inDenver.state)
    }

    @Test
    fun hoursAreEvaluatedInThePoisZoneBoiseVsLosAngeles() {
        // Idaho is split: Boise is Mountain, the panhandle is Pacific.
        val eta = Instant.parse("2027-06-15T03:30:00Z") // 21:30 MDT, 20:30 PDT
        assertEquals(OpenState.CLOSED, evaluator.evaluate(poi("Mo-Su 06:00-21:00", tz = boise), eta).state)
        assertEquals(OpenState.TIGHT, evaluator.evaluate(poi("Mo-Su 06:00-21:00", tz = losAngeles), eta).state)
    }

    @Test
    fun weekdayComesFromThePoisZone() {
        // Sunday 23:30 in Phoenix is already Monday 00:30 in Denver.
        val eta = Instant.parse("2027-06-21T06:30:00Z")
        val hours = "Mo-Sa 00:00-24:00; Su off"
        val inPhoenix = evaluator.evaluate(poi(hours, tz = phoenix), eta)
        assertEquals(DayOfWeek.SUNDAY, inPhoenix.etaLocal.dayOfWeek)
        assertEquals(OpenState.CLOSED, inPhoenix.state)
        assertEquals(ZonedDateTime.of(2027, 6, 21, 0, 0, 0, 0, phoenix), inPhoenix.opensAt)

        val inDenver = evaluator.evaluate(poi(hours, tz = denver), eta)
        assertEquals(DayOfWeek.MONDAY, inDenver.etaLocal.dayOfWeek)
        assertEquals(OpenState.OPEN, inDenver.state)
    }

    @Test
    fun edmontonAndDenverShareAnOffset() {
        // The Tour Divide's Banff -> Montana crossing changes zone id but not wall-clock time.
        val eta = Instant.parse("2027-06-15T02:45:00Z")
        val banff = evaluator.evaluate(poi("Mo-Su 07:00-21:00", tz = edmonton), eta)
        val montana = evaluator.evaluate(poi("Mo-Su 07:00-21:00", tz = denver), eta)
        assertEquals(banff.etaLocal.toLocalDateTime(), montana.etaLocal.toLocalDateTime())
        assertEquals(OpenState.TIGHT, banff.state)
        assertEquals(OpenState.TIGHT, montana.state)
    }

    @Test
    fun confidenceFollowsSourceWeightingAndAge() {
        val asOf = LocalDate.of(2027, 6, 14)
        val recent = LocalDate.of(2027, 6, 1)
        val phone = ConfidenceModel.confidence(HoursSource.PHONE_CALL, recent, asOf)
        val sheet = ConfidenceModel.confidence(HoursSource.COMMUNITY_SHEET, recent, asOf)
        val report = ConfidenceModel.confidence(HoursSource.RIDER_REPORT, recent, asOf)
        val osm = ConfidenceModel.confidence(HoursSource.OSM, null, asOf)
        val none = ConfidenceModel.confidence(HoursSource.NONE, recent, asOf)

        assertTrue(phone.score > sheet.score)
        assertTrue(sheet.score > report.score)
        assertTrue(report.score > osm.score)
        assertTrue(osm.score > none.score)
        assertEquals(ConfidenceLevel.HIGH, phone.level)
        assertEquals(ConfidenceLevel.LOW, osm.level)
        assertEquals(ConfidenceLevel.NONE, none.level)

        // An old phone call is worth less than a fresh one.
        val oldPhone = ConfidenceModel.confidence(HoursSource.PHONE_CALL, LocalDate.of(2025, 6, 1), asOf)
        assertTrue(oldPhone.score < phone.score)
        assertEquals(ConfidenceLevel.MEDIUM, oldPhone.level)
    }

    @Test
    fun hoursSourceParsesJsonValues() {
        assertEquals(HoursSource.PHONE_CALL, HoursSource.fromJson("phone_call"))
        assertEquals(HoursSource.COMMUNITY_SHEET, HoursSource.fromJson("community_sheet"))
        assertEquals(HoursSource.NONE, HoursSource.fromJson(null))
        assertEquals(HoursSource.NONE, HoursSource.fromJson("carrier_pigeon"))
    }
}
