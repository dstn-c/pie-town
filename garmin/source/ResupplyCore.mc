import Toybox.Lang;
import Toybox.Math;
import Toybox.Time;
import Toybox.Time.Gregorian;

//! Compact foreground-only stop representation.
//! Supports both v1 route-mile stops (`isNearby = false`, `routeMile`, `detourM`)
//! and v2 GPS-nearby stops (`isNearby = true`, `lat`, `lon`).
//! Spans are stored as a flat Array<Number> of [start0, end0, start1, end1, ...] UTC epoch minutes
//! (safe in signed 32-bit Number: ~30,000,000 vs max 2,147,483,647).
class ResupplyStop {
    public var cat as Number;
    public var isNearby as Boolean;
    public var routeMile as Float;
    public var detourM as Number;
    public var lat as Float;
    public var lon as Float;
    public var name as String;
    public var spanKind as Number;
    public var spans as Array<Number>?;

    public function initialize(
        catVal as Number,
        isNearbyVal as Boolean,
        mileVal as Float,
        detourVal as Number,
        latVal as Float,
        lonVal as Float,
        nameVal as String,
        kindVal as Number,
        spansVal as Array<Number>?
    ) {
        cat = catVal;
        isNearby = isNearbyVal;
        routeMile = mileVal;
        detourM = detourVal;
        lat = latVal;
        lon = lonVal;
        name = nameVal;
        spanKind = kindVal;
        spans = spansVal;
    }
}

class FeedData {
    public var isNearby as Boolean;
    public var routeId as String;
    public var version as Number;
    public var lastMile as Float;
    public var centerLat as Float;
    public var centerLon as Float;
    public var stops as Array<ResupplyStop>;

    public function initialize(
        isNearbyVal as Boolean,
        routeIdVal as String,
        versionVal as Number,
        lastMileVal as Float,
        centerLatVal as Float,
        centerLonVal as Float,
        stopsVal as Array<ResupplyStop>
    ) {
        isNearby = isNearbyVal;
        routeId = routeIdVal;
        version = versionVal;
        lastMile = lastMileVal;
        centerLat = centerLatVal;
        centerLon = centerLonVal;
        stops = stopsVal;
    }
}

class StopEval {
    public var stop as ResupplyStop;
    public var distAheadMi as Float;
    public var bearingLabel as String;
    public var etaOffsetMin as Number;
    public var etaMin as Number;
    public var state as Number;
    public var closesAtMin as Number?;
    public var opensAtMin as Number?;

    public function initialize(
        stopVal as ResupplyStop,
        distMiVal as Float,
        bearingLabelVal as String,
        etaOffsetVal as Number,
        etaMinVal as Number,
        stateVal as Number,
        closesVal as Number?,
        opensVal as Number?
    ) {
        stop = stopVal;
        distAheadMi = distMiVal;
        bearingLabel = bearingLabelVal;
        etaOffsetMin = etaOffsetVal;
        etaMin = etaMinVal;
        state = stateVal;
        closesAtMin = closesVal;
        opensAtMin = opensVal;
    }
}

class CategorySummary {
    public var nearest as StopEval;
    public var fallback as StopEval?;

    public function initialize(nearestVal as StopEval, fallbackVal as StopEval?) {
        nearest = nearestVal;
        fallback = fallbackVal;
    }
}

//! Plain-text feed parser, ETA evaluator, nearby geometry math, and display formatters (foreground-only).
module ResupplyCore {
    const CAT_FOOD = 0;
    const CAT_WATER = 1;
    const CAT_LODGING = 2;
    const CAT_BIKE = 3;

    const SPAN_UNKNOWN = 0;
    const SPAN_CLOSED = 1;
    const SPAN_LIST = 2;

    const STATE_OPEN = 0;
    const STATE_TIGHT = 1;
    const STATE_CLOSED = 2;
    const STATE_UNKNOWN = 3;

    const METERS_PER_MILE = 1609.344f;
    const METERS_PER_DEG_LAT = 111320.0f;
    const DEG_TO_RAD = 0.0174532925f;
    const RAD_TO_DEG = 57.2957795f;
    const NEARBY_HEADING_CONE_DEG = 110.0f;
    const NEARBY_CLOSE_M = 1500.0f;
    const MAX_STOPS = 30;
    const MAX_ETA_MIN = 525600; // 1 year cap to keep nowMin + etaOffsetMin well within 32-bit signed Number

    function isAutoMode(routeId as String) as Boolean {
        return routeId.length() == 0 || routeId.toLower().equals("auto");
    }

    //! Parse plain-text feed:
    //!   v1 route-mile mode:
    //!     Header: v1|<routeId>|<version>|<lastMile>
    //!     Stops:  <cat>|<routeMile>|<detourM>|<name>|<spans>
    //!   v2 GPS-nearby mode:
    //!     Header: v2|nearby|<lat3>|<lon3>
    //!     Stops:  <cat>|<lat4>|<lon4>|<name>|<spans>
    function parseFeed(text as String?) as FeedData? {
        if (text == null || text.length() < 4) {
            return null;
        }

        var rem = text as String;
        var headerLine = "";
        var nl = rem.find("\n");
        if (nl != null) {
            var h = rem.substring(0, nl);
            headerLine = (h != null) ? stripCr(h) : "";
            var nextRem = rem.substring(nl + 1, rem.length());
            rem = (nextRem != null) ? nextRem : "";
        } else {
            headerLine = stripCr(rem);
            rem = "";
        }

        var hdr = splitByPipe(headerLine, 4);
        if (hdr.size() < 4) {
            return null;
        }

        var isNearby = false;
        var routeId = "";
        var version = 0;
        var lastMile = 0.0f;
        var centerLat = 0.0f;
        var centerLon = 0.0f;

        if (hdr[0].equals("v1")) {
            isNearby = false;
            routeId = trimString(hdr[1]);
            var verNum = hdr[2].toNumber();
            version = (verNum != null) ? verNum : 0;
            var lmFloat = hdr[3].toFloat();
            lastMile = (lmFloat != null && lmFloat > 0.0f) ? lmFloat : 0.0f;
        } else if (hdr[0].equals("v2")) {
            var modeTag = trimString(hdr[1]);
            if (!modeTag.equals("nearby")) {
                return null;
            }
            isNearby = true;
            routeId = "auto";
            version = 2;
            var cLat = hdr[2].toFloat();
            var cLon = hdr[3].toFloat();
            if (cLat != null && cLat >= -90.0f && cLat <= 90.0f) {
                centerLat = cLat;
            }
            if (cLon != null && cLon >= -180.0f && cLon <= 180.0f) {
                centerLon = cLon;
            }
        } else {
            return null;
        }

        var stops = [] as Array<ResupplyStop>;
        while (rem.length() > 0 && stops.size() < MAX_STOPS) {
            var line = "";
            var idx = rem.find("\n");
            if (idx != null) {
                var ln = rem.substring(0, idx);
                line = (ln != null) ? stripCr(ln) : "";
                var next = rem.substring(idx + 1, rem.length());
                rem = (next != null) ? next : "";
            } else {
                line = stripCr(rem);
                rem = "";
            }

            if (line.length() == 0) {
                continue;
            }

            var stop = isNearby ? parseNearbyStopLine(line) : parseStopLine(line);
            if (stop != null) {
                stops.add(stop);
            }
        }

        return new FeedData(isNearby, routeId, version, lastMile, centerLat, centerLon, stops);
    }

    function parseStopLine(line as String) as ResupplyStop? {
        var parts = splitByPipe(line, 7);
        if (parts.size() < 5) {
            return null;
        }

        var cat = parseCategory(parts[0]);
        if (cat < 0) {
            return null;
        }

        var mileVal = parts[1].toFloat();
        if (mileVal == null) {
            return null;
        }

        var detourNum = parts[2].toNumber();
        var detourM = (detourNum != null && detourNum >= 0) ? detourNum : 0;

        var name = trimString(parts[3]);
        if (name.length() == 0) {
            name = "Stop";
        }

        var spanToken = trimString(parts[4]);
        var spanKind = SPAN_UNKNOWN;
        var spans = null as Array<Number>?;

        if (spanToken.length() == 0 || spanToken.equals("U")) {
            spanKind = SPAN_UNKNOWN;
        } else if (spanToken.equals("C")) {
            spanKind = SPAN_CLOSED;
        } else {
            spans = parseSpans(spanToken);
            if (spans != null && spans.size() >= 2) {
                spanKind = SPAN_LIST;
            } else {
                spanKind = SPAN_UNKNOWN;
                spans = null;
            }
        }

        var latVal = 0.0f;
        var lonVal = 0.0f;
        if (parts.size() >= 7) {
            var pLat = parts[5].toFloat();
            var pLon = parts[6].toFloat();
            if (pLat != null && pLon != null
                && pLat >= -90.0f && pLat <= 90.0f
                && pLon >= -180.0f && pLon <= 180.0f
                && !(pLat == 0.0f && pLon == 0.0f)) {
                latVal = pLat;
                lonVal = pLon;
            }
        }

        return new ResupplyStop(cat, false, mileVal, detourM, latVal, lonVal, name, spanKind, spans);
    }

    function parseNearbyStopLine(line as String) as ResupplyStop? {
        var parts = splitByPipe(line, 5);
        if (parts.size() < 5) {
            return null;
        }

        var cat = parseCategory(parts[0]);
        if (cat < 0) {
            return null;
        }

        var latVal = parts[1].toFloat();
        var lonVal = parts[2].toFloat();
        if (latVal == null || lonVal == null
            || latVal < -90.0f || latVal > 90.0f
            || lonVal < -180.0f || lonVal > 180.0f) {
            return null;
        }

        var name = trimString(parts[3]);
        if (name.length() == 0) {
            name = "Stop";
        }

        var spanToken = trimString(parts[4]);
        var spanKind = SPAN_UNKNOWN;
        var spans = null as Array<Number>?;

        if (spanToken.length() == 0 || spanToken.equals("U")) {
            spanKind = SPAN_UNKNOWN;
        } else if (spanToken.equals("C")) {
            spanKind = SPAN_CLOSED;
        } else {
            spans = parseSpans(spanToken);
            if (spans != null && spans.size() >= 2) {
                spanKind = SPAN_LIST;
            } else {
                spanKind = SPAN_UNKNOWN;
                spans = null;
            }
        }

        return new ResupplyStop(cat, true, 0.0f, 0, latVal, lonVal, name, spanKind, spans);
    }

    function parseCategory(token as String) as Number {
        if (token.equals("F")) {
            return CAT_FOOD;
        } else if (token.equals("W")) {
            return CAT_WATER;
        } else if (token.equals("L")) {
            return CAT_LODGING;
        } else if (token.equals("B")) {
            return CAT_BIKE;
        }
        return -1;
    }

    //! Parse comma-separated `start-end` UTC epoch-minute pairs into a flat Array<Number>.
    function parseSpans(token as String) as Array<Number>? {
        var out = [] as Array<Number>;
        var rem = token;
        while (rem.length() > 0) {
            var item = "";
            var comma = rem.find(",");
            if (comma != null) {
                var part = rem.substring(0, comma);
                item = (part != null) ? part : "";
                var next = rem.substring(comma + 1, rem.length());
                rem = (next != null) ? next : "";
            } else {
                item = rem;
                rem = "";
            }

            var dash = item.find("-");
            if (dash == null || dash <= 0 || dash >= item.length() - 1) {
                continue;
            }
            var sStr = item.substring(0, dash);
            var eStr = item.substring(dash + 1, item.length());
            if (sStr == null || eStr == null) {
                continue;
            }
            var sNum = sStr.toNumber();
            var eNum = eStr.toNumber();
            if (sNum != null && eNum != null && eNum > sNum) {
                out.add(sNum);
                out.add(eNum);
            }
        }
        return (out.size() >= 2) ? out : null;
    }

    //! Evaluate a single stop's ETA and open/tight/closed/unknown state from a precomputed distance.
    function evaluateStopWithDistance(
        stop as ResupplyStop,
        distAheadMi as Float,
        bearingLabel as String,
        speedMps as Float,
        nowMin as Number,
        tightMarginMin as Number
    ) as StopEval {
        var safeDistMi = (distAheadMi > 0.0f) ? distAheadMi : 0.0f;
        var distAheadM = safeDistMi * METERS_PER_MILE;
        var etaOffsetMin = 0;
        if (distAheadM > 0.0f) {
            var safeSpeed = (speedMps > 0.5f) ? speedMps : 0.5f;
            var minsFloat = (distAheadM / safeSpeed) / 60.0f;
            etaOffsetMin = Math.ceil(minsFloat).toNumber();
            if (etaOffsetMin < 0) {
                etaOffsetMin = 0;
            } else if (etaOffsetMin > MAX_ETA_MIN) {
                etaOffsetMin = MAX_ETA_MIN;
            }
        }

        var etaMin = nowMin + etaOffsetMin;
        var state = STATE_UNKNOWN;
        var closesAtMin = null as Number?;
        var opensAtMin = null as Number?;

        if (stop.spanKind == SPAN_UNKNOWN) {
            state = STATE_UNKNOWN;
        } else if (stop.spanKind == SPAN_CLOSED) {
            state = STATE_CLOSED;
        } else {
            var spans = stop.spans;
            if (spans == null || spans.size() < 2) {
                state = STATE_UNKNOWN;
            } else {
                var matched = false;
                var n = spans.size();
                for (var i = 0; i + 1 < n; i += 2) {
                    var startMin = spans[i];
                    var endMin = spans[i + 1];
                    if (etaMin >= startMin && etaMin < endMin) {
                        matched = true;
                        closesAtMin = endMin;
                        if ((endMin - etaMin) <= tightMarginMin) {
                            state = STATE_TIGHT;
                        } else {
                            state = STATE_OPEN;
                        }
                        break;
                    }
                    if (startMin > etaMin) {
                        if (opensAtMin == null || startMin < opensAtMin) {
                            opensAtMin = startMin;
                        }
                    }
                }
                if (!matched) {
                    state = STATE_CLOSED;
                }
            }
        }

        return new StopEval(stop, safeDistMi, bearingLabel, etaOffsetMin, etaMin, state, closesAtMin, opensAtMin);
    }

    //! Evaluate a single v1 route-mile stop's ETA and open/tight/closed/unknown state.
    function evaluateStop(
        stop as ResupplyStop,
        currentMile as Float,
        speedMps as Float,
        nowMin as Number,
        tightMarginMin as Number
    ) as StopEval {
        var distAheadMi = stop.routeMile - currentMile;
        if (distAheadMi < 0.0f) {
            distAheadMi = 0.0f;
        }
        return evaluateStopWithDistance(stop, distAheadMi, "", speedMps, nowMin, tightMarginMin);
    }

    //! Find nearest upcoming v1 stop of `cat` (`routeMile >= currentMile - 0.1`), plus
    //! the next open/tight fallback stop of the same category if nearest is CLOSED.
    function summarize(
        stops as Array<ResupplyStop>,
        cat as Number,
        currentMile as Float,
        speedMps as Float,
        nowMin as Number,
        tightMarginMin as Number
    ) as CategorySummary? {
        var nearest = null as StopEval?;
        var fallback = null as StopEval?;
        var minMile = currentMile - 0.1f;
        var count = stops.size();

        for (var i = 0; i < count; i += 1) {
            var stop = stops[i];
            if (stop.cat != cat || stop.isNearby || stop.routeMile < minMile) {
                continue;
            }

            var eval = evaluateStop(stop, currentMile, speedMps, nowMin, tightMarginMin);
            if (nearest == null) {
                nearest = eval;
                if (eval.state != STATE_CLOSED) {
                    break;
                }
            } else if (eval.state == STATE_OPEN || eval.state == STATE_TIGHT) {
                fallback = eval;
                break;
            }
        }

        if (nearest == null) {
            return null;
        }
        return new CategorySummary(nearest, fallback);
    }

    //! GPS-aware named-route summary (used when free-riding with GPS and not actively navigating):
    //! - If near the route (<= 3 mi from a route stop), snaps to that stop's route mile and
    //!   guarantees distance is never less than real GPS distance.
    //! - If off-route / far from the start (> 3 mi away), computes real GPS distance + bearing
    //!   from the rider's actual location to the closest stop of `cat` on the route.
    function summarizeRouteWithGps(
        stops as Array<ResupplyStop>,
        cat as Number,
        myLat as Float,
        myLon as Float,
        speedMps as Float,
        nowMin as Number,
        tightMarginMin as Number
    ) as CategorySummary? {
        var count = stops.size();
        var bestRouteIdx = -1;
        var bestRouteDistM = 1.0e12f;
        for (var i = 0; i < count; i += 1) {
            var s = stops[i];
            if (s.isNearby || (s.lat == 0.0f && s.lon == 0.0f)) {
                continue;
            }
            var dm = approxDistMeters(myLat, myLon, s.lat, s.lon);
            if (dm < bestRouteDistM) {
                bestRouteDistM = dm;
                bestRouteIdx = i;
            }
        }

        if (bestRouteIdx < 0) {
            return null;
        }

        // On or near the route (<= 3.0 mi): snap route mile and use max(routeDiff, gpsDist)
        if (bestRouteDistM <= 4828.0f) {
            var snapMile = stops[bestRouteIdx].routeMile;
            var minMile = snapMile - 0.1f;
            var nearest = null as StopEval?;
            var fallback = null as StopEval?;

            for (var j = 0; j < count; j += 1) {
                var stop = stops[j];
                if (stop.cat != cat || stop.isNearby || stop.routeMile < minMile) {
                    continue;
                }
                var distMi = stop.routeMile - snapMile;
                if (distMi < 0.0f) {
                    distMi = 0.0f;
                }
                if (!(stop.lat == 0.0f && stop.lon == 0.0f)) {
                    var gpsMi = approxDistMeters(myLat, myLon, stop.lat, stop.lon) / METERS_PER_MILE;
                    if (gpsMi > distMi) {
                        distMi = gpsMi;
                    }
                }
                var ev = evaluateStopWithDistance(stop, distMi, "", speedMps, nowMin, tightMarginMin);
                if (nearest == null) {
                    nearest = ev;
                    if (ev.state != STATE_CLOSED) {
                        break;
                    }
                } else if (ev.state == STATE_OPEN || ev.state == STATE_TIGHT) {
                    fallback = ev;
                    break;
                }
            }
            if (nearest == null) {
                return null;
            }
            return new CategorySummary(nearest, fallback);
        }

        // Far from route (> 3.0 mi, e.g. at home or riding to the start): real GPS distance + bearing
        var myLatRad = myLat * DEG_TO_RAD;
        var cosLat = Math.cos(myLatRad).toFloat();
        var bestIdx = -1;
        var bestDistM = 1.0e12f;
        var bestBearing = 0.0f;

        for (var k = 0; k < count; k += 1) {
            var st = stops[k];
            if (st.cat != cat || st.isNearby || (st.lat == 0.0f && st.lon == 0.0f)) {
                continue;
            }
            var dLatM = (st.lat - myLat) * METERS_PER_DEG_LAT;
            var dLonM = (st.lon - myLon) * METERS_PER_DEG_LAT * cosLat;
            var dM = Math.sqrt(dLatM * dLatM + dLonM * dLonM).toFloat();
            if (dM < bestDistM) {
                bestDistM = dM;
                bestIdx = k;
                var bDeg = Math.atan2(dLonM, dLatM).toFloat() * RAD_TO_DEG;
                if (bDeg < 0.0f) {
                    bDeg += 360.0f;
                }
                bestBearing = bDeg;
            }
        }

        if (bestIdx < 0) {
            return null;
        }

        var label = (bestDistM >= 25.0f) ? bearingToCardinal(bestBearing) : "";
        var nearEv = evaluateStopWithDistance(
            stops[bestIdx], bestDistM / METERS_PER_MILE, label, speedMps, nowMin, tightMarginMin
        );
        var fbEv = null as StopEval?;
        if (nearEv.state == STATE_CLOSED) {
            var fbBestDistM = 1.0e12f;
            for (var m = 0; m < count; m += 1) {
                if (m == bestIdx) {
                    continue;
                }
                var st2 = stops[m];
                if (st2.cat != cat || st2.isNearby || (st2.lat == 0.0f && st2.lon == 0.0f)) {
                    continue;
                }
                var dLat2 = (st2.lat - myLat) * METERS_PER_DEG_LAT;
                var dLon2 = (st2.lon - myLon) * METERS_PER_DEG_LAT * cosLat;
                var dM2 = Math.sqrt(dLat2 * dLat2 + dLon2 * dLon2).toFloat();
                if (dM2 < fbBestDistM) {
                    var bDeg2 = Math.atan2(dLon2, dLat2).toFloat() * RAD_TO_DEG;
                    if (bDeg2 < 0.0f) {
                        bDeg2 += 360.0f;
                    }
                    var cand = evaluateStopWithDistance(
                        st2, dM2 / METERS_PER_MILE, bearingToCardinal(bDeg2), speedMps, nowMin, tightMarginMin
                    );
                    if (cand.state == STATE_OPEN || cand.state == STATE_TIGHT) {
                        fbBestDistM = dM2;
                        fbEv = cand;
                    }
                }
            }
        }
        return new CategorySummary(nearEv, fbEv);
    }

    //! Find nearest v2 GPS-nearby stop of `cat` using fast flat-earth equirectangular math.
    //! When `myHeadingDeg` is in 0..359 (rider moving), prefers stops within +/-110 deg of heading
    //! or within 1500 m, falling back to overall nearest if none are ahead.
    //! If the chosen nearest stop is CLOSED, also finds the closest OPEN/TIGHT fallback stop.
    function computeNearbySummary(
        stops as Array<ResupplyStop>,
        cat as Number,
        nowMin as Number,
        myLat as Float,
        myLon as Float,
        myHeadingDeg as Number,
        speedMps as Float,
        tightMarginMin as Number
    ) as CategorySummary? {
        var count = stops.size();
        if (count == 0) {
            return null;
        }

        var myLatRad = myLat * DEG_TO_RAD;
        var cosLat = Math.cos(myLatRad).toFloat();
        var useHeading = (myHeadingDeg >= 0 && myHeadingDeg <= 359);
        var hdgFloat = myHeadingDeg.toFloat();

        var bestPrefIdx = -1;
        var bestPrefDistM = 1.0e12f;
        var bestPrefBearing = 0.0f;

        var bestAnyIdx = -1;
        var bestAnyDistM = 1.0e12f;
        var bestAnyBearing = 0.0f;

        for (var i = 0; i < count; i += 1) {
            var stop = stops[i];
            if (stop.cat != cat || !stop.isNearby) {
                continue;
            }

            var dLatM = (stop.lat - myLat) * METERS_PER_DEG_LAT;
            var dLonM = (stop.lon - myLon) * METERS_PER_DEG_LAT * cosLat;
            var distM = Math.sqrt(dLatM * dLatM + dLonM * dLonM).toFloat();
            var bearingDeg = Math.atan2(dLonM, dLatM).toFloat() * RAD_TO_DEG;
            if (bearingDeg < 0.0f) {
                bearingDeg += 360.0f;
            }

            if (distM < bestAnyDistM) {
                bestAnyIdx = i;
                bestAnyDistM = distM;
                bestAnyBearing = bearingDeg;
            }

            var isPreferred = !useHeading
                || distM <= NEARBY_CLOSE_M
                || angleDiffDeg(bearingDeg, hdgFloat) <= NEARBY_HEADING_CONE_DEG;
            if (isPreferred && distM < bestPrefDistM) {
                bestPrefIdx = i;
                bestPrefDistM = distM;
                bestPrefBearing = bearingDeg;
            }
        }

        var chosenIdx = (bestPrefIdx >= 0) ? bestPrefIdx : bestAnyIdx;
        if (chosenIdx < 0) {
            return null;
        }
        var chosenDistM = (bestPrefIdx >= 0) ? bestPrefDistM : bestAnyDistM;
        var chosenBearing = (bestPrefIdx >= 0) ? bestPrefBearing : bestAnyBearing;

        var nearestLabel = (chosenDistM >= 25.0f) ? bearingToCardinal(chosenBearing) : "";
        var nearest = evaluateStopWithDistance(
            stops[chosenIdx],
            chosenDistM / METERS_PER_MILE,
            nearestLabel,
            speedMps,
            nowMin,
            tightMarginMin
        );

        var fallback = null as StopEval?;
        if (nearest.state == STATE_CLOSED) {
            var fbPrefEval = null as StopEval?;
            var fbPrefDistM = 1.0e12f;
            var fbAnyEval = null as StopEval?;
            var fbAnyDistM = 1.0e12f;

            for (var j = 0; j < count; j += 1) {
                if (j == chosenIdx) {
                    continue;
                }
                var cand = stops[j];
                if (cand.cat != cat || !cand.isNearby) {
                    continue;
                }

                var cLatM = (cand.lat - myLat) * METERS_PER_DEG_LAT;
                var cLonM = (cand.lon - myLon) * METERS_PER_DEG_LAT * cosLat;
                var cDistM = Math.sqrt(cLatM * cLatM + cLonM * cLonM).toFloat();
                var cBearing = Math.atan2(cLonM, cLatM).toFloat() * RAD_TO_DEG;
                if (cBearing < 0.0f) {
                    cBearing += 360.0f;
                }

                var cPref = !useHeading
                    || cDistM <= NEARBY_CLOSE_M
                    || angleDiffDeg(cBearing, hdgFloat) <= NEARBY_HEADING_CONE_DEG;

                if ((cPref && cDistM < fbPrefDistM) || (cDistM < fbAnyDistM)) {
                    var cLabel = (cDistM >= 25.0f) ? bearingToCardinal(cBearing) : "";
                    var ev = evaluateStopWithDistance(
                        cand,
                        cDistM / METERS_PER_MILE,
                        cLabel,
                        speedMps,
                        nowMin,
                        tightMarginMin
                    );
                    if (ev.state == STATE_OPEN || ev.state == STATE_TIGHT) {
                        if (cDistM < fbAnyDistM) {
                            fbAnyDistM = cDistM;
                            fbAnyEval = ev;
                        }
                        if (cPref && cDistM < fbPrefDistM) {
                            fbPrefDistM = cDistM;
                            fbPrefEval = ev;
                        }
                    }
                }
            }

            fallback = (fbPrefEval != null) ? fbPrefEval : fbAnyEval;
        }

        return new CategorySummary(nearest, fallback);
    }

    //! Fast flat-earth distance in meters between two lat/lon points.
    function approxDistMeters(lat1 as Float, lon1 as Float, lat2 as Float, lon2 as Float) as Float {
        var cosLat = Math.cos(((lat1 + lat2) * 0.5f) * DEG_TO_RAD).toFloat();
        var dLatM = (lat2 - lat1) * METERS_PER_DEG_LAT;
        var dLonM = (lon2 - lon1) * METERS_PER_DEG_LAT * cosLat;
        return Math.sqrt(dLatM * dLatM + dLonM * dLonM).toFloat();
    }

    function angleDiffDeg(a as Float, b as Float) as Float {
        var d = a - b;
        while (d > 180.0f) {
            d -= 360.0f;
        }
        while (d < -180.0f) {
            d += 360.0f;
        }
        return (d < 0.0f) ? -d : d;
    }

    function bearingToCardinal(bearingDeg as Float) as String {
        var idx = Math.floor((bearingDeg + 22.5f) / 45.0f).toNumber() % 8;
        if (idx < 0) {
            idx += 8;
        }
        if (idx == 0) {
            return "N";
        } else if (idx == 1) {
            return "NE";
        } else if (idx == 2) {
            return "E";
        } else if (idx == 3) {
            return "SE";
        } else if (idx == 4) {
            return "S";
        } else if (idx == 5) {
            return "SW";
        } else if (idx == 6) {
            return "W";
        }
        return "NW";
    }

    function stateLabel(state as Number) as String {
        if (state == STATE_OPEN) {
            return "OPEN";
        } else if (state == STATE_TIGHT) {
            return "TIGHT";
        } else if (state == STATE_CLOSED) {
            return "CLSD";
        }
        return "?";
    }

    function formatDistance(distMi as Float, imperial as Boolean) as String {
        if (imperial) {
            if (distMi < 10.0f) {
                return distMi.format("%.1f") + "mi";
            }
            return Math.round(distMi).toNumber().toString() + "mi";
        }
        var km = distMi * 1.609344f;
        if (km < 10.0f) {
            return km.format("%.1f") + "km";
        }
        return Math.round(km).toNumber().toString() + "km";
    }

    function formatDuration(mins as Number) as String {
        if (mins <= 0) {
            return "<1m";
        }
        if (mins < 60) {
            return mins.toString() + "m";
        }
        var h = mins / 60;
        var m = mins % 60;
        if (h >= 24 || m == 0) {
            return h.toString() + "h";
        }
        return h.toString() + "h" + m.toString() + "m";
    }

    function formatClock(epochMin as Number, is24h as Boolean) as String {
        var info = Gregorian.info(new Time.Moment(epochMin * 60), Time.FORMAT_SHORT);
        if (is24h) {
            return info.hour.format("%02d") + ":" + info.min.format("%02d");
        }
        var h12 = info.hour % 12;
        if (h12 == 0) {
            h12 = 12;
        }
        var suffix = (info.hour >= 12) ? "p" : "a";
        return h12.toString() + ":" + info.min.format("%02d") + suffix;
    }

    function formatHint(eval as StopEval, is24h as Boolean) as String {
        if ((eval.state == STATE_OPEN || eval.state == STATE_TIGHT) && eval.closesAtMin != null) {
            var closeMin = eval.closesAtMin as Number;
            if ((closeMin - eval.etaMin) >= 18 * 60) {
                return "24h";
            }
            return "cls " + formatClock(closeMin, is24h);
        }
        if (eval.state == STATE_CLOSED && eval.opensAtMin != null) {
            return "opn " + formatClock(eval.opensAtMin as Number, is24h);
        }
        return "";
    }

    function stripCr(s as String) as String {
        var len = s.length();
        if (len > 0) {
            var tail = s.substring(len - 1, len);
            if (tail != null && tail.equals("\r")) {
                var cut = s.substring(0, len - 1);
                return (cut != null) ? cut : "";
            }
        }
        return s;
    }

    function trimString(s as String) as String {
        var start = 0;
        var end = s.length();
        while (start < end) {
            var ch = s.substring(start, start + 1);
            if (ch != null && (ch.equals(" ") || ch.equals("\t") || ch.equals("\r") || ch.equals("\n"))) {
                start += 1;
            } else {
                break;
            }
        }
        while (end > start) {
            var ch = s.substring(end - 1, end);
            if (ch != null && (ch.equals(" ") || ch.equals("\t") || ch.equals("\r") || ch.equals("\n"))) {
                end -= 1;
            } else {
                break;
            }
        }
        if (end <= start) {
            return "";
        }
        var trimmed = s.substring(start, end);
        return (trimmed != null) ? trimmed : "";
    }

    function splitByPipe(line as String, maxParts as Number) as Array<String> {
        var out = [] as Array<String>;
        var rem = line;
        while (out.size() < maxParts - 1) {
            var idx = rem.find("|");
            if (idx == null) {
                break;
            }
            var piece = rem.substring(0, idx);
            out.add((piece != null) ? piece : "");
            var next = rem.substring(idx + 1, rem.length());
            rem = (next != null) ? next : "";
        }
        out.add(rem);
        return out;
    }
}
