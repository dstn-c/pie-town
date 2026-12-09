package pietown.core.hours

import java.time.ZonedDateTime

/**
 * Evaluates an OSM `opening_hours` string.
 *
 * Callers pass [at] already converted to the POI's own time zone; implementations read the
 * local wall-clock date/time from it.
 *
 * The full OSM syntax will come from a dedicated library (choice pending, see PLAN §3.3).
 * Until then [SimpleHoursEvaluator] covers the common forms.
 */
interface HoursEvaluator {
    /** True if open at [at], false if closed, null if [hours] cannot be understood. */
    fun isOpen(hours: String, at: ZonedDateTime): Boolean?

    /**
     * The first instant after [at] at which the open/closed state flips (in [at]'s zone),
     * or null if [hours] cannot be understood or no change is found within the search horizon
     * (e.g. `24/7`).
     */
    fun nextChange(hours: String, at: ZonedDateTime): ZonedDateTime?
}
