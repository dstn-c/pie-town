import Toybox.Application.Properties;
import Toybox.Application.Storage;
import Toybox.Background;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;

//! Minimal background service delegate for Edge 530 (~16-20 KB background RAM).
//! Fetches compact plain-text stop feed (never JSON) and returns raw text via Background.exit().
//! Supports both automatic GPS-nearby mode (`v2|`) and named route-mile mode (`v1|`).
(:background)
class PieTownBg extends System.ServiceDelegate {
    private const MAX_FEED_CHARS = 3500;

    public function initialize() {
        ServiceDelegate.initialize();
    }

    public function onTemporalEvent() as Void {
        var routeId = readRouteId();
        var url = "";

        if (isAutoMode(routeId)) {
            var latVal = readStoredFloat("lastLat");
            var lonVal = readStoredFloat("lastLon");
            if (latVal == null || lonVal == null
                || latVal <= -89.9f || latVal >= 89.9f
                || lonVal <= -179.9f || lonVal >= 179.9f
                || (latVal == 0.0f && lonVal == 0.0f)) {
                Background.exit("ERR|NO_GPS");
                return;
            }

            if (!System.getDeviceSettings().phoneConnected) {
                Background.exit("ERR|NO_PHONE");
                return;
            }

            url = "https://pietown.bike/garmin/nearby?lat="
                + latVal.format("%.2f")
                + "&lon=" + lonVal.format("%.2f")
                + "&cat=FW";

            var storedHdg = Storage.getValue("lastHdg");
            if (storedHdg instanceof Number) {
                var hdg = storedHdg as Number;
                if (hdg >= 0 && hdg <= 359) {
                    url = url + "&hdg=" + hdg.toString();
                }
            }
        } else {
            if (!System.getDeviceSettings().phoneConnected) {
                Background.exit("ERR|NO_PHONE");
                return;
            }

            var fromMile = 0.0f;
            var cachedRoute = Storage.getValue("feedRoute");
            if (cachedRoute instanceof String && (cachedRoute as String).equals(routeId)) {
                var mileVal = readStoredFloat("lastMile");
                if (mileVal != null && mileVal > 0.5f) {
                    fromMile = mileVal - 0.5f;
                }
            }

            url = "https://pietown.bike/garmin/" + routeId
                + "?limit=16&cat=FW&coords=1";
            if (fromMile > 0.0f) {
                url = url + "&from=" + fromMile.format("%.1f");
            }
            var rLat = readStoredFloat("lastLat");
            var rLon = readStoredFloat("lastLon");
            if (rLat != null && rLon != null
                && rLat > -89.9f && rLat < 89.9f
                && rLon > -179.9f && rLon < 179.9f
                && !(rLat == 0.0f && rLon == 0.0f)) {
                url = url + "&lat=" + rLat.format("%.2f") + "&lon=" + rLon.format("%.2f");
            }
        }

        var options = {
            :method => Communications.HTTP_REQUEST_METHOD_GET,
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_TEXT_PLAIN
        };

        Communications.makeWebRequest(url, null, options, method(:onReceive));
    }

    public function onReceive(
        responseCode as Number,
        data as Communications.ContentType or Null
    ) as Void {
        if (responseCode != 200) {
            Background.exit("ERR|HTTP " + responseCode.toString());
            return;
        }
        if (!(data instanceof String)) {
            Background.exit("ERR|BAD_TYPE");
            return;
        }

        var text = data as String;
        if (text.length() < 4) {
            Background.exit("ERR|BAD_FMT");
            return;
        }
        var prefix = text.substring(0, 3);
        if (prefix == null || (!prefix.equals("v1|") && !prefix.equals("v2|"))) {
            Background.exit("ERR|BAD_FMT");
            return;
        }

        if (text.length() > MAX_FEED_CHARS) {
            text = trimToLineBoundary(text, MAX_FEED_CHARS);
        }

        Background.exit(text);
    }

    private function isAutoMode(routeId as String) as Boolean {
        return routeId.length() == 0 || routeId.toLower().equals("auto");
    }

    private function readStoredFloat(key as String) as Float? {
        var val = Storage.getValue(key);
        if (val instanceof Float) {
            return val as Float;
        }
        if (val instanceof Double) {
            return (val as Double).toFloat();
        }
        if (val instanceof Number) {
            return (val as Number).toFloat();
        }
        return null;
    }

    //! Read and trim routeId property safely without toCharArray() allocations.
    private function readRouteId() as String {
        var raw = null;
        try {
            raw = Properties.getValue("routeId");
        } catch (ex) {
            return "auto";
        }
        if (!(raw instanceof String)) {
            return "auto";
        }
        var s = raw as String;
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

    //! Trim oversized payload at the last complete newline within maxLen.
    //! Walks forward using find("\n") to avoid allocating a large Char array.
    private function trimToLineBoundary(text as String, maxLen as Number) as String {
        var cut = text.substring(0, maxLen);
        if (cut == null) {
            return "";
        }
        var lastNl = -1;
        var offset = 0;
        var rem = cut;
        while (true) {
            var idx = rem.find("\n");
            if (idx == null) {
                break;
            }
            lastNl = offset + idx;
            offset = lastNl + 1;
            var next = rem.substring(idx + 1, rem.length());
            if (next == null) {
                break;
            }
            rem = next;
        }
        if (lastNl > 0) {
            var complete = cut.substring(0, lastNl);
            if (complete != null) {
                return complete;
            }
        }
        return cut;
    }
}
