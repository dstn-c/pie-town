import Toybox.Lang;
import Toybox.Math;
import Toybox.Time;
import Toybox.Time.Gregorian;

//! Compact foreground-only stop representation.
//! Spans are stored as a flat Array<Number> of [start0, end0, start1, end1, ...] UTC epoch minutes
//! (safe in signed 32-bit Number: ~30,000,000 vs max 2,147,483,647).
class ResupplyStop {
    public var cat as Number;
    public var routeMile as Float;
    public var detourM as Number;
    public var name as String;
    public var spanKind as Number;
    public var spans as Array<Number>?;

    public function initialize(
        catVal as Number,
        mileVal as Float,
        detourVal as Number,
        nameVal as String,
        kindVal as Number,
        spansVal as Array<Number>?
    ) {
        cat = catVal;
        routeMile = mileVal;
        detourM = detourVal;
        name = nameVal;
        spanKind = kindVal;
        spans = spansVal;
    }
}

class FeedData {
    public var routeId as String;
    public var version as Number;
    public var lastMile as Float;
    public var stops as Array<ResupplyStop>;

    public function initialize(
        routeIdVal as String,
        versionVal as Number,
        lastMileVal as Float,
        stopsVal as Array<ResupplyStop>
    ) {
        routeId = routeIdVal;
        version = versionVal;
        lastMile = lastMileVal;
        stops = stopsVal;
    }
}

class StopEval {
    public var stop as ResupplyStop;
    public var distAheadMi as Float;
    public var etaOffsetMin as Number;
    public var etaMin as Number;
    public var state as Number;
    public var closesAtMin as Number?;
    public var opensAtMin as Number?;

    public function initialize(
        stopVal as ResupplyStop,
        distMiVal as Float,
        etaOffsetVal as Number,
        etaMinVal as Number,
        stateVal as Number,
        closesVal as Number?,
        opensVal as Number?
    ) {
        stop = stopVal;
        distAheadMi = distMiVal;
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

//! Plain-text feed parser, ETA evaluator, and display formatters (foreground-only).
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
    const MAX_STOPS = 30;
    const MAX_ETA_MIN = 525600; // 1 year cap to keep nowMin + etaOffsetMin well within 32-bit signed Number

    //! Parse plain-text feed:
    //!   Line 1: v1|<routeId>|<version>|<lastMile>
    //!   Stops:  <cat>|<routeMile>|<detourM>|<name>|<spans>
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
        if (hdr.size() < 4 || !hdr[0].equals("v1")) {
            return null;
        }

        var routeId = trimString(hdr[1]);
        var verNum = hdr[2].toNumber();
        var version = (verNum != null) ? verNum : 0;
        var lmFloat = hdr[3].toFloat();
        var lastMile = (lmFloat != null && lmFloat > 0.0f) ? lmFloat : 0.0f;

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

            var stop = parseStopLine(line);
            if (stop != null) {
                stops.add(stop);
            }
        }

        return new FeedData(routeId, version, lastMile, stops);
    }

    function parseStopLine(line as String) as ResupplyStop? {
        var parts = splitByPipe(line, 5);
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

        return new ResupplyStop(cat, mileVal, detourM, name, spanKind, spans);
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

    //! Evaluate a single stop's ETA and open/tight/closed/unknown state.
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

        var distAheadM = distAheadMi * METERS_PER_MILE;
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

        return new StopEval(stop, distAheadMi, etaOffsetMin, etaMin, state, closesAtMin, opensAtMin);
    }

    //! Find nearest upcoming stop of `cat` (`routeMile >= currentMile - 0.1`), plus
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
            if (stop.cat != cat || stop.routeMile < minMile) {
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
