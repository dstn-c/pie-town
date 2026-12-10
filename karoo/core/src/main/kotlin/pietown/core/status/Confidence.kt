package pietown.core.status

import pietown.core.model.HoursSource
import java.time.LocalDate
import java.time.temporal.ChronoUnit

enum class ConfidenceLevel { HIGH, MEDIUM, LOW, NONE }

/** How much to trust a POI's hours: [score] in 0.0..1.0 and a coarse [level] for display. */
data class Confidence(val score: Double, val level: ConfidenceLevel) {
    companion object {
        val NONE = Confidence(0.0, ConfidenceLevel.NONE)
    }
}

/**
 * Confidence in a POI's hours from its source and how long ago they were verified
 * (PLAN §5.5 weighting: phone-verified > tracker/device consensus > single report > OSM).
 *
 * score = source weight × age factor. The numbers are first guesses meant to be tuned;
 * only their ordering matters to the UI today.
 */
object ConfidenceModel {

    fun sourceWeight(source: HoursSource): Double = when (source) {
        HoursSource.PHONE_CALL -> 1.0
        HoursSource.TRACKER -> 0.85
        HoursSource.DEVICE -> 0.85
        // A curated community sheet aggregates several riders' reports, so it ranks above a single report.
        HoursSource.COMMUNITY_SHEET -> 0.75
        HoursSource.RIDER_REPORT -> 0.6
        HoursSource.OSM -> 0.45
        HoursSource.NONE -> 0.0
    }

    /**
     * 1.0 if verified within 30 days of [asOf], then 0.85 (≤ 90 days), 0.65 (≤ 1 year), 0.4 (older).
     * An unknown verification date (typical for OSM) counts as 0.6.
     */
    fun ageFactor(verifiedAt: LocalDate?, asOf: LocalDate): Double {
        if (verifiedAt == null) return 0.6
        val days = ChronoUnit.DAYS.between(verifiedAt, asOf)
        return when {
            days <= 30 -> 1.0
            days <= 90 -> 0.85
            days <= 365 -> 0.65
            else -> 0.4
        }
    }

    /** Confidence of hours from [source] verified on [verifiedAt], judged as of [asOf] (normally the ETA date). */
    fun confidence(source: HoursSource, verifiedAt: LocalDate?, asOf: LocalDate): Confidence {
        val score = sourceWeight(source) * ageFactor(verifiedAt, asOf)
        val level = when {
            score >= 0.7 -> ConfidenceLevel.HIGH
            score >= 0.4 -> ConfidenceLevel.MEDIUM
            score > 0.0 -> ConfidenceLevel.LOW
            else -> ConfidenceLevel.NONE
        }
        return Confidence(score, level)
    }
}
