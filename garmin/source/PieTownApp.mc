import Toybox.Application;
import Toybox.Application.Properties;
import Toybox.Application.Storage;
import Toybox.Background;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;
import Toybox.WatchUi;

//! Main Connect IQ Data Field application entry point.
//! Annotated (:background) because AppBase hosts both getInitialView() and getServiceDelegate().
(:background)
class PieTownApp extends Application.AppBase {
    private const SYNC_INTERVAL_SEC = 5 * 60;

    private var _view as PieTownView?;

    public function initialize() {
        AppBase.initialize();
    }

    public function onStart(state as Dictionary?) as Void {
    }

    public function onStop(state as Dictionary?) as Void {
    }

    (:typecheck(disableBackgroundCheck))
    public function getInitialView() as [Views] or [Views, InputDelegates] {
        scheduleSync();
        var view = new PieTownView();
        _view = view;
        return [view];
    }

    public function getServiceDelegate() as [ServiceDelegate] {
        return [new PieTownBg()];
    }

    //! Trigger an immediate sync (or earliest allowed by Garmin's 5-min cooldown),
    //! called when GPS fix arrives in auto mode or settings change.
    public function requestSyncSoon() as Void {
        scheduleSync();
    }

    (:typecheck(disableBackgroundCheck))
    public function onBackgroundData(data as PersistableType) as Void {
        if (!(data instanceof String)) {
            scheduleSync();
            return;
        }
        var text = data as String;
        if (text.length() < 4) {
            scheduleSync();
            return;
        }
        var errPrefix = text.substring(0, 4);
        if (errPrefix != null && errPrefix.equals("ERR|")) {
            var errMsg = (text.length() > 4) ? text.substring(4, text.length()) : "UNKNOWN";
            if (errMsg == null || errMsg.length() == 0) {
                errMsg = "UNKNOWN";
            }
            Storage.setValue("lastErr", errMsg);
            var errView = _view;
            if (errView != null) {
                errView.onFeedUpdated();
            }
            scheduleSync();
            return;
        }

        var prefix = text.substring(0, 3);
        var isV1 = (prefix != null && prefix.equals("v1|"));
        var isV2 = (prefix != null && prefix.equals("v2|"));
        if (!isV1 && !isV2) {
            scheduleSync();
            return;
        }

        var feedRoute = "auto";
        if (isV1) {
            feedRoute = extractHeaderRouteId(text);
            if (feedRoute.length() == 0) {
                feedRoute = readRouteId();
            }
        }

        var prevRoute = Storage.getValue("feedRoute");
        if (!(prevRoute instanceof String && (prevRoute as String).equals(feedRoute))) {
            Storage.deleteValue("lastMile");
        }

        Storage.deleteValue("lastErr");
        Storage.setValue("feedText", text);
        Storage.setValue("feedRoute", feedRoute);
        Storage.setValue("feedAtMin", Time.now().value() / 60);

        var view = _view;
        if (view != null) {
            view.onFeedUpdated();
        }
        scheduleSync();
    }

    (:typecheck(disableBackgroundCheck))
    public function onSettingsChanged() as Void {
        scheduleSync();
        var view = _view;
        if (view != null) {
            view.onSettingsUpdated();
        }
    }

    //! Register a 5-minute temporal background event (immediate when eligible)
    //! for both auto GPS-nearby mode and named-route mode.
    private function scheduleSync() as Void {
        if (!(Toybox.System has :ServiceDelegate)) {
            return;
        }

        var routeId = readRouteId();
        var autoMode = isAutoMode(routeId);

        // In auto mode with no stored GPS position yet, schedule a 5-minute fallback timer
        // instead of burning the immediate slot on ERR|NO_GPS before the first GPS fix arrives.
        if (autoMode && (Storage.getValue("lastLat") == null || Storage.getValue("lastLon") == null)) {
            try {
                Background.registerForTemporalEvent(new Time.Duration(SYNC_INTERVAL_SEC));
            } catch (ex) {
            }
            return;
        }

        var now = Time.now();
        var lastTime = Background.getLastTemporalEventTime();
        if (lastTime == null || now.subtract(lastTime).value() >= SYNC_INTERVAL_SEC) {
            try {
                Background.registerForTemporalEvent(now);
                return;
            } catch (ex instanceof Background.InvalidBackgroundTimeException) {
                try {
                    Background.registerForTemporalEvent(new Time.Duration(SYNC_INTERVAL_SEC));
                } catch (ex2) {
                }
                return;
            } catch (ex) {
                return;
            }
        }

        try {
            Background.registerForTemporalEvent(new Time.Duration(SYNC_INTERVAL_SEC));
        } catch (ex instanceof Background.InvalidBackgroundTimeException) {
            // Within Garmin's 5-minute temporal cooldown; next scheduled event remains active.
        } catch (ex) {
        }
    }

    private function isAutoMode(routeId as String) as Boolean {
        return routeId.length() == 0 || routeId.toLower().equals("auto");
    }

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

    //! Parse `<routeId>` from header line `v1|<routeId>|<version>|<lastMile>`.
    private function extractHeaderRouteId(text as String) as String {
        var rest = text.substring(3, text.length());
        if (rest == null) {
            return "";
        }
        var nl = rest.find("\n");
        var headerRest = (nl != null) ? rest.substring(0, nl) : rest;
        if (headerRest == null) {
            return "";
        }
        var bar = headerRest.find("|");
        if (bar == null || bar <= 0) {
            return "";
        }
        var rid = headerRest.substring(0, bar);
        return (rid != null) ? rid : "";
    }
}
