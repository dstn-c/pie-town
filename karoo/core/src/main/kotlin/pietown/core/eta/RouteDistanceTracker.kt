package pietown.core.eta

/**
 * Turns karoo-ext navigation values into "distance along route" (meters from the route start),
 * per docs/research/karoo-side.md (PR #16):
 *
 * - On route with no rejoin polyline: `routeDistance − DISTANCE_TO_DESTINATION`.
 * - Off route, rejoining, or values missing: hold the last good value (the rider has not made
 *   progress along the route that we can measure).
 *
 * The result feeds [PositionSample.distanceAlongRouteM] and `currentRouteM` for [EtaEngine].
 * Not thread-safe; call from one place (the extension's navigation/stream collector).
 */
class RouteDistanceTracker {

    /** Last good distance along the route, or null before the first one. */
    var lastDistanceM: Double? = null
        private set

    /**
     * @param routeDistanceM Total length of the loaded route.
     * @param distanceToDestinationM Karoo's DISTANCE_TO_DESTINATION.
     * @param onRouteWithoutRejoin True when on route and Karoo shows no rejoin polyline.
     * @return The distance along the route to use now (possibly the held value).
     */
    fun update(routeDistanceM: Double?, distanceToDestinationM: Double?, onRouteWithoutRejoin: Boolean): Double? {
        if (onRouteWithoutRejoin && routeDistanceM != null && distanceToDestinationM != null && routeDistanceM > 0.0) {
            val along = (routeDistanceM - distanceToDestinationM).coerceIn(0.0, routeDistanceM)
            lastDistanceM = along
        }
        return lastDistanceM
    }

    /** Forget the held value, e.g. when a different route is loaded. */
    fun reset() {
        lastDistanceM = null
    }
}
