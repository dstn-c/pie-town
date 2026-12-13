import Toybox.Activity;
import Toybox.Application;
import Toybox.Application.Properties;
import Toybox.Application.Storage;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.Position;
import Toybox.System;
import Toybox.Time;
import Toybox.WatchUi;

//! Custom Garmin Data Field view rendering upcoming Food & Water resupply status.
//! Supports automatic GPS-nearby mode (`auto`, v2 feed) and named route-mile mode (v1 feed).
//! Adapts to Edge dark/light themes and tall (>= 100 px) vs compact (< 100 px) field layouts.
class PieTownView extends WatchUi.DataField {
    private const MOVING_THRESHOLD_MPS = 1.5f;
    private const EMA_ALPHA = 0.02f;
    private const MPH_TO_MPS = 0.44704f;
    private const GPS_PERSIST_DIST_M = 1000.0f;
    private const PAD_X = 6;

    // Settings
    private var _routeId as String = "auto";
    private var _isAutoMode as Boolean = true;
    private var _imperial as Boolean = true;
    private var _defaultSpeedMph as Number = 10;
    private var _tightMarginMin as Number = 30;
    private var _routeLengthOverrideMi as Float = 0.0f;

    // Parsed feed cache (raw string dropped immediately after parse to save RAM)
    private var _hasMatchingFeed as Boolean = false;
    private var _feedIsNearby as Boolean = false;
    private var _feedLastMile as Float = 0.0f;
    private var _stops as Array<ResupplyStop> = [] as Array<ResupplyStop>;
    private var _lastErr as String = "";

    // Live ride state (route-mile mode)
    private var _currentMile as Float = 0.0f;
    private var _lastSavedMile as Float = -10.0f;
    private var _hasNavDist as Boolean = false;
    private var _emaSpeedMps as Float = 0.0f;
    private var _hasMovingEma as Boolean = false;

    // Live & cached GPS state (auto nearby mode)
    private var _hasGpsPos as Boolean = false;
    private var _hadGpsFix as Boolean = false;
    private var _lat as Float = 0.0f;
    private var _lon as Float = 0.0f;
    private var _headingDeg as Number = -1;
    private var _hasSavedPos as Boolean = false;
    private var _lastSavedLat as Float = 0.0f;
    private var _lastSavedLon as Float = 0.0f;

    // Latest evaluated summaries
    private var _foodSummary as CategorySummary?;
    private var _waterSummary as CategorySummary?;

    public function initialize() {
        DataField.initialize();
        loadSettings();
        loadCachedGps();
        reloadFromStorage();
        recomputeSummaries(defaultSpeedMps());
    }

    public function onFeedUpdated() as Void {
        reloadFromStorage();
        recomputeSummaries(effectiveSpeedMps(null));
        WatchUi.requestUpdate();
    }

    public function onSettingsUpdated() as Void {
        var prevRoute = _routeId;
        var prevAuto = _isAutoMode;
        loadSettings();
        var modeChanged = (_isAutoMode != prevAuto) || (!_isAutoMode && !_routeId.equals(prevRoute));
        if (modeChanged) {
            _currentMile = 0.0f;
            _lastSavedMile = -10.0f;
            Storage.deleteValue("lastMile");
            Storage.deleteValue("lastErr");
        }
        reloadFromStorage();
        recomputeSummaries(effectiveSpeedMps(null));
        WatchUi.requestUpdate();
    }

    public function compute(info as Activity.Info) as Void {
        var curSpeed = info.currentSpeed;
        var isMoving = (curSpeed != null && curSpeed > MOVING_THRESHOLD_MPS);
        if (isMoving && curSpeed != null) {
            if (!_hasMovingEma) {
                _emaSpeedMps = curSpeed;
                _hasMovingEma = true;
            } else {
                _emaSpeedMps = EMA_ALPHA * curSpeed + (1.0f - EMA_ALPHA) * _emaSpeedMps;
            }
        }

        // Always track live GPS position in both auto-nearby and named-route modes.
        // Fall back to activity startLocation or system last-known GPS (Position.getInfo)
        // when indoors or before a fresh satellite lock arrives.
        var loc = info.currentLocation;
        if (loc == null && info has :startLocation) {
            loc = info.startLocation;
        }
        if (loc == null && !_hasGpsPos) {
            loc = readSystemPosition();
        }
        if (loc != null) {
            var deg = loc.toDegrees();
            if (deg.size() >= 2) {
                var lat = deg[0].toFloat();
                var lon = deg[1].toFloat();
                if (isValidLatLon(lat, lon)) {
                    _lat = lat;
                    _lon = lon;
                    _hasGpsPos = true;

                    if (isMoving && info.currentHeading != null) {
                        var hdgRad = info.currentHeading as Float;
                        var hdgDeg = Math.round(hdgRad * ResupplyCore.RAD_TO_DEG).toNumber() % 360;
                        if (hdgDeg < 0) {
                            hdgDeg += 360;
                        }
                        _headingDeg = hdgDeg;
                    }

                    var firstFix = !_hadGpsFix;
                    _hadGpsFix = true;

                    var movedFar = !_hasSavedPos
                        || ResupplyCore.approxDistMeters(_lat, _lon, _lastSavedLat, _lastSavedLon) >= GPS_PERSIST_DIST_M;

                    if (firstFix || movedFar) {
                        persistGpsPosition();
                        if (_lastErr.equals("NO_GPS")) {
                            _lastErr = "";
                            Storage.deleteValue("lastErr");
                        }
                        if (_isAutoMode) {
                            if (!_hasMatchingFeed || movedFar) {
                                triggerSyncSoon();
                            }
                        } else if (firstFix && !_hasNavDist) {
                            triggerSyncSoon();
                        }
                    }
                }
            }
        }

        if (!_isAutoMode) {
            var totalMile = (_routeLengthOverrideMi > 0.0f) ? _routeLengthOverrideMi : _feedLastMile;

            var distToDest = null as Float?;
            if (info has :distanceToDestination) {
                distToDest = info.distanceToDestination;
            }

            if (distToDest != null && totalMile > 0.0f) {
                _hasNavDist = true;
                var remMi = distToDest / ResupplyCore.METERS_PER_MILE;
                var mile = totalMile - remMi;
                _currentMile = (mile > 0.0f) ? mile : 0.0f;
                maybePersistMile();
            } else {
                _hasNavDist = false;
                if (info.elapsedDistance != null) {
                    var mile = (info.elapsedDistance as Float) / ResupplyCore.METERS_PER_MILE;
                    _currentMile = (mile > 0.0f) ? mile : 0.0f;
                    maybePersistMile();
                }
            }
        }

        recomputeSummaries(effectiveSpeedMps(info.averageSpeed));
    }

    public function onUpdate(dc as Dc) as Void {
        var bgColor = getBackgroundColor();
        var isDark = (bgColor == Graphics.COLOR_BLACK);
        var fgColor = isDark ? Graphics.COLOR_WHITE : Graphics.COLOR_BLACK;
        var mutedColor = isDark ? Graphics.COLOR_LT_GRAY : Graphics.COLOR_DK_GRAY;
        var dividerColor = isDark ? Graphics.COLOR_DK_GRAY : Graphics.COLOR_LT_GRAY;

        dc.setColor(fgColor, bgColor);
        dc.clear();

        var w = dc.getWidth();
        var h = dc.getHeight();

        if (!_hasMatchingFeed) {
            var maxW = w - PAD_X * 2;
            var errColor = isDark ? Graphics.COLOR_RED : Graphics.COLOR_DK_RED;
            if (_isAutoMode) {
                if (!_hasGpsPos && (_lastErr.equals("NO_GPS") || _lastErr.length() == 0)) {
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, "Waiting for GPS", Graphics.FONT_XTINY, maxW),
                        fitText(dc, "to find stops", Graphics.FONT_XTINY, maxW),
                        fgColor, mutedColor, mutedColor
                    );
                } else if (!System.getDeviceSettings().phoneConnected) {
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, "Connect phone", Graphics.FONT_XTINY, maxW),
                        fitText(dc, "to sync stops", Graphics.FONT_XTINY, maxW),
                        fgColor, mutedColor, mutedColor
                    );
                } else if (_lastErr.length() > 0 && !_lastErr.equals("NO_GPS")) {
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, "Nearby mode", Graphics.FONT_XTINY, maxW),
                        fitText(dc, "Err: " + _lastErr, Graphics.FONT_XTINY, maxW),
                        fgColor, mutedColor, errColor
                    );
                } else if (!_hasGpsPos) {
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, "Waiting for GPS", Graphics.FONT_XTINY, maxW),
                        fitText(dc, "to find stops", Graphics.FONT_XTINY, maxW),
                        fgColor, mutedColor, mutedColor
                    );
                } else {
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, "Syncing nearby...", Graphics.FONT_XTINY, maxW),
                        "",
                        fgColor, mutedColor, mutedColor
                    );
                }
            } else {
                if (!System.getDeviceSettings().phoneConnected) {
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, "Connect phone", Graphics.FONT_XTINY, maxW),
                        fitText(dc, "to sync route", Graphics.FONT_XTINY, maxW),
                        fgColor, mutedColor, mutedColor
                    );
                } else if (_lastErr.length() > 0) {
                    var errTitle = _lastErr.equals("HTTP 404") ? "Unknown route ID" : _routeId;
                    var errDetail = _lastErr.equals("HTTP 404") ? "See pietown.bike/race" : ("Err: " + _lastErr);
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, errTitle, Graphics.FONT_XTINY, maxW),
                        fitText(dc, errDetail, Graphics.FONT_XTINY, maxW),
                        fgColor, mutedColor, errColor
                    );
                } else {
                    drawCenteredThreeLine(
                        dc, w, h,
                        "Pie Town",
                        fitText(dc, "Syncing...", Graphics.FONT_XTINY, maxW),
                        fitText(dc, _routeId, Graphics.FONT_XTINY, maxW),
                        fgColor, mutedColor, mutedColor
                    );
                }
            }
            return;
        }

        var is24h = System.getDeviceSettings().is24Hour;

        if (h >= 100) {
            var midY = h / 2;
            var foodAccent = isDark ? Graphics.COLOR_YELLOW : Graphics.COLOR_ORANGE;
            var waterAccent = isDark ? Graphics.COLOR_BLUE : Graphics.COLOR_DK_BLUE;

            drawFullBlock(
                dc, 0, midY - 1,
                "FOOD", foodAccent, _foodSummary,
                isDark, is24h
            );

            dc.setColor(dividerColor, Graphics.COLOR_TRANSPARENT);
            dc.drawLine(PAD_X, midY, w - PAD_X, midY);

            drawFullBlock(
                dc, midY + 1, h - midY - 1,
                "WATER", waterAccent, _waterSummary,
                isDark, is24h
            );
        } else {
            var summary = (_foodSummary != null) ? _foodSummary : _waterSummary;
            var label = (_foodSummary != null) ? "FOOD" : "WATER";
            drawCompactBlock(dc, w, h, label, summary, fgColor, mutedColor, is24h);
        }
    }

    private function drawFullBlock(
        dc as Dc,
        topY as Number,
        blockH as Number,
        label as String,
        labelColor as Graphics.ColorType,
        summary as CategorySummary?,
        isDark as Boolean,
        is24h as Boolean
    ) as Void {
        var w = dc.getWidth();
        var fgColor = isDark ? Graphics.COLOR_WHITE : Graphics.COLOR_BLACK;
        var mutedColor = isDark ? Graphics.COLOR_LT_GRAY : Graphics.COLOR_DK_GRAY;
        var x = PAD_X;
        var innerW = w - PAD_X * 2;
        var smallFont = Graphics.FONT_XTINY;
        var nameFont = (blockH >= 96) ? Graphics.FONT_SMALL : Graphics.FONT_TINY;
        var smallH = Graphics.getFontHeight(smallFont);
        var nameH = Graphics.getFontHeight(nameFont);

        var y = topY + 2;

        // Row 1: Category label (left) + status pill (right)
        dc.setColor(labelColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, smallFont, label, Graphics.TEXT_JUSTIFY_LEFT);

        if (summary == null) {
            dc.setColor(mutedColor, Graphics.COLOR_TRANSPARENT);
            var noneY = topY + (blockH - nameH) / 2;
            if (noneY < y + smallH) {
                noneY = y + smallH;
            }
            var emptyMsg = _feedIsNearby ? "None nearby" : "None ahead";
            dc.drawText(x, noneY, smallFont, emptyMsg, Graphics.TEXT_JUSTIFY_LEFT);
            return;
        }

        var nearest = summary.nearest;
        drawStatePill(dc, w - PAD_X, y, nearest.state, smallFont);
        y += smallH + 1;

        // Row 2: Stop name
        var stopName = fitText(dc, nearest.stop.name, nameFont, innerW);
        dc.setColor(fgColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, nameFont, stopName, Graphics.TEXT_JUSTIFY_LEFT);
        y += nameH;

        // Row 3: Distance (+ bearing in nearby mode) + ETA duration + close/open hint
        var detail = formatEvalDetail(nearest, is24h, true);
        detail = fitText(dc, detail, smallFont, innerW);
        dc.setColor(mutedColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, smallFont, detail, Graphics.TEXT_JUSTIFY_LEFT);
        y += smallH;

        // Row 4 (optional): Fallback open stop when nearest is CLOSED and room permits
        if (nearest.state == ResupplyCore.STATE_CLOSED && (y + smallH <= topY + blockH + 1)) {
            var fb = summary.fallback;
            var fbText = "Next open: none";
            if (fb != null) {
                var fbDist = ResupplyCore.formatDistance(fb.distAheadMi, _imperial);
                if (fb.bearingLabel.length() > 0) {
                    fbText = "->" + fb.stop.name + " " + fbDist + " " + fb.bearingLabel
                        + " " + ResupplyCore.formatDuration(fb.etaOffsetMin);
                } else {
                    fbText = "->" + fb.stop.name + " " + fbDist
                        + " " + ResupplyCore.formatDuration(fb.etaOffsetMin);
                }
            }
            fbText = fitText(dc, fbText, smallFont, innerW);
            dc.setColor(fgColor, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x, y, smallFont, fbText, Graphics.TEXT_JUSTIFY_LEFT);
        }
    }

    private function drawCompactBlock(
        dc as Dc,
        w as Number,
        h as Number,
        label as String,
        summary as CategorySummary?,
        fgColor as Graphics.ColorType,
        mutedColor as Graphics.ColorType,
        is24h as Boolean
    ) as Void {
        var x = PAD_X;
        var innerW = w - PAD_X * 2;
        var smallFont = Graphics.FONT_XTINY;
        var mainFont = (h >= 64) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
        var smallH = Graphics.getFontHeight(smallFont);
        var mainH = Graphics.getFontHeight(mainFont);

        if (summary == null) {
            var emptyMsg = _feedIsNearby ? "None nearby" : "None ahead";
            drawCenteredTwoLine(dc, w, h, label, emptyMsg, fgColor, mutedColor);
            return;
        }

        var nearest = summary.nearest;
        var totalTextH = mainH + smallH + 2;
        var y = (h - totalTextH) / 2;
        if (y < 2) {
            y = 2;
        }

        // Row 1: Stop name (left) + colored status pill (right)
        var pillW = drawStatePill(dc, w - PAD_X, y, nearest.state, smallFont);
        var nameMaxW = innerW - pillW - 4;
        if (nameMaxW < 24) {
            nameMaxW = 24;
        }
        var nameText = fitText(dc, nearest.stop.name, mainFont, nameMaxW);
        dc.setColor(fgColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, mainFont, nameText, Graphics.TEXT_JUSTIFY_LEFT);

        // Row 2: Distance (+ bearing) + ETA (plus close/open hint on wider fields)
        var y2 = y + mainH + 1;
        var detail = formatEvalDetail(nearest, is24h, w >= 180);
        detail = fitText(dc, detail, smallFont, innerW);
        dc.setColor(mutedColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y2, smallFont, detail, Graphics.TEXT_JUSTIFY_LEFT);
    }

    private function formatEvalDetail(
        eval as StopEval,
        is24h as Boolean,
        includeHint as Boolean
    ) as String {
        var distStr = ResupplyCore.formatDistance(eval.distAheadMi, _imperial);
        var etaStr = ResupplyCore.formatDuration(eval.etaOffsetMin);
        var detail = (eval.bearingLabel.length() > 0)
            ? (distStr + " " + eval.bearingLabel + " · in " + etaStr)
            : (distStr + " in " + etaStr);
        if (includeHint) {
            var hint = ResupplyCore.formatHint(eval, is24h);
            if (hint.length() > 0) {
                detail = detail + " " + hint;
            }
        }
        return detail;
    }

    //! Draw a right-aligned colored state pill and return its pixel width.
    private function drawStatePill(
        dc as Dc,
        rightX as Number,
        y as Number,
        state as Number,
        font as FontDefinition
    ) as Number {
        var text = ResupplyCore.stateLabel(state);
        var tw = dc.getTextWidthInPixels(text, font);
        var th = Graphics.getFontHeight(font);
        var padX = 4;
        var pillW = tw + padX * 2;
        var pillH = th;
        var pillX = rightX - pillW;

        var pillBg = Graphics.COLOR_DK_GRAY;
        var pillFg = Graphics.COLOR_WHITE;
        if (state == ResupplyCore.STATE_OPEN) {
            pillBg = Graphics.COLOR_DK_GREEN;
            pillFg = Graphics.COLOR_WHITE;
        } else if (state == ResupplyCore.STATE_TIGHT) {
            pillBg = Graphics.COLOR_ORANGE;
            pillFg = Graphics.COLOR_WHITE;
        } else if (state == ResupplyCore.STATE_CLOSED) {
            pillBg = Graphics.COLOR_DK_RED;
            pillFg = Graphics.COLOR_WHITE;
        }

        dc.setColor(pillBg, Graphics.COLOR_TRANSPARENT);
        dc.fillRoundedRectangle(pillX, y, pillW, pillH, 3);
        dc.setColor(pillFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(pillX + padX, y, font, text, Graphics.TEXT_JUSTIFY_LEFT);

        return pillW;
    }

    private function drawCenteredTwoLine(
        dc as Dc,
        w as Number,
        h as Number,
        line1 as String,
        line2 as String,
        fgColor as Graphics.ColorType,
        mutedColor as Graphics.ColorType
    ) as Void {
        var f1 = Graphics.FONT_TINY;
        var f2 = Graphics.FONT_XTINY;
        var h1 = Graphics.getFontHeight(f1);
        var h2 = Graphics.getFontHeight(f2);
        var topY = (h - (h1 + h2 + 2)) / 2;
        if (topY < 2) {
            topY = 2;
        }

        dc.setColor(fgColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, topY, f1, line1, Graphics.TEXT_JUSTIFY_CENTER);
        dc.setColor(mutedColor, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, topY + h1 + 2, f2, line2, Graphics.TEXT_JUSTIFY_CENTER);
    }

    private function drawCenteredThreeLine(
        dc as Dc,
        w as Number,
        h as Number,
        line1 as String,
        line2 as String,
        line3 as String,
        color1 as Graphics.ColorType,
        color2 as Graphics.ColorType,
        color3 as Graphics.ColorType
    ) as Void {
        var f1 = (h >= 72) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
        var f2 = Graphics.FONT_XTINY;
        var h1 = Graphics.getFontHeight(f1);
        var h2 = Graphics.getFontHeight(f2);
        var gap = (h >= 72) ? 2 : 1;
        var hasLine3 = (line3.length() > 0);
        var totalH = hasLine3 ? (h1 + h2 + h2 + gap * 2) : (h1 + h2 + gap);
        var topY = (h - totalH) / 2;
        if (topY < 2) {
            topY = 2;
        }

        dc.setColor(color1, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, topY, f1, line1, Graphics.TEXT_JUSTIFY_CENTER);
        dc.setColor(color2, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, topY + h1 + gap, f2, line2, Graphics.TEXT_JUSTIFY_CENTER);
        if (hasLine3) {
            dc.setColor(color3, Graphics.COLOR_TRANSPARENT);
            dc.drawText(w / 2, topY + h1 + h2 + gap * 2, f2, line3, Graphics.TEXT_JUSTIFY_CENTER);
        }
    }

    //! Truncate text with ".." so it stays within maxW pixels.
    private function fitText(
        dc as Dc,
        text as String,
        font as FontDefinition,
        maxW as Number
    ) as String {
        if (maxW <= 0 || dc.getTextWidthInPixels(text, font) <= maxW) {
            return text;
        }
        var ell = "..";
        var len = text.length();
        while (len > 1) {
            len -= 1;
            var sub = text.substring(0, len);
            if (sub != null) {
                var candidate = sub + ell;
                if (dc.getTextWidthInPixels(candidate, font) <= maxW) {
                    return candidate;
                }
            }
        }
        return ell;
    }

    private function loadSettings() as Void {
        _routeId = readStringProp("routeId", "auto");
        _isAutoMode = ResupplyCore.isAutoMode(_routeId);
        _imperial = readBoolProp("imperial", true);
        _defaultSpeedMph = readNumberProp("defaultSpeedMph", 10);
        if (_defaultSpeedMph < 3) {
            _defaultSpeedMph = 3;
        }
        _tightMarginMin = readNumberProp("tightMarginMin", 30);
        if (_tightMarginMin < 1) {
            _tightMarginMin = 1;
        }
        _routeLengthOverrideMi = readFloatProp("routeLengthMi", 0.0f);
        if (_routeLengthOverrideMi < 0.0f) {
            _routeLengthOverrideMi = 0.0f;
        }
    }

    private function loadCachedGps() as Void {
        var latVal = readStoredFloat("lastLat");
        var lonVal = readStoredFloat("lastLon");
        if (latVal != null && lonVal != null && isValidLatLon(latVal, lonVal)) {
            _lat = latVal;
            _lon = lonVal;
            _hasGpsPos = true;
            _hasSavedPos = true;
            _lastSavedLat = latVal;
            _lastSavedLon = lonVal;
            return;
        }
        var sysLoc = readSystemPosition();
        if (sysLoc != null) {
            var deg = sysLoc.toDegrees();
            if (deg.size() >= 2) {
                var sLat = deg[0].toFloat();
                var sLon = deg[1].toFloat();
                if (isValidLatLon(sLat, sLon)) {
                    _lat = sLat;
                    _lon = sLon;
                    _hasGpsPos = true;
                    persistGpsPosition();
                }
            }
        }
    }

    //! Read last-known or live GPS location from Toybox.Position (works indoors on Edge devices).
    private function readSystemPosition() as Position.Location? {
        try {
            var posInfo = Position.getInfo();
            if (posInfo != null && posInfo.position != null
                && posInfo.accuracy != Position.QUALITY_NOT_AVAILABLE) {
                return posInfo.position;
            }
        } catch (ex) {
        }
        return null;
    }

    private function reloadFromStorage() as Void {
        _hasMatchingFeed = false;
        _feedIsNearby = false;
        _feedLastMile = 0.0f;
        _stops = [] as Array<ResupplyStop>;
        _lastErr = "";

        var storedErr = Storage.getValue("lastErr");
        if (storedErr instanceof String) {
            _lastErr = storedErr as String;
        }

        var rawFeed = Storage.getValue("feedText");
        if (!(rawFeed instanceof String)) {
            return;
        }

        var parsed = ResupplyCore.parseFeed(rawFeed as String);
        if (parsed == null) {
            return;
        }

        if (_isAutoMode) {
            if (!parsed.isNearby) {
                return;
            }
            if (!_hasGpsPos && isValidLatLon(parsed.centerLat, parsed.centerLon)) {
                _lat = parsed.centerLat;
                _lon = parsed.centerLon;
                _hasGpsPos = true;
            }
        } else {
            if (parsed.isNearby) {
                return;
            }
            var storedRoute = Storage.getValue("feedRoute");
            var feedRoute = (parsed.routeId.length() > 0)
                ? parsed.routeId
                : ((storedRoute instanceof String) ? (storedRoute as String) : "");

            if (!feedRoute.equals(_routeId)) {
                return;
            }
        }

        _hasMatchingFeed = true;
        _feedIsNearby = parsed.isNearby;
        _feedLastMile = parsed.lastMile;
        _stops = parsed.stops;

        // Restore last known mile for route mode if activity hasn't reported progress yet.
        if (!_feedIsNearby && _currentMile <= 0.0f) {
            var storedMile = readStoredFloat("lastMile");
            if (storedMile != null) {
                _currentMile = storedMile;
                _lastSavedMile = _currentMile;
            }
        }
    }

    private function recomputeSummaries(speedMps as Float) as Void {
        if (!_hasMatchingFeed || _stops.size() == 0) {
            _foodSummary = null;
            _waterSummary = null;
            return;
        }
        var nowMin = Time.now().value() / 60;
        if (_feedIsNearby) {
            if (!_hasGpsPos) {
                _foodSummary = null;
                _waterSummary = null;
                return;
            }
            _foodSummary = ResupplyCore.computeNearbySummary(
                _stops, ResupplyCore.CAT_FOOD, nowMin, _lat, _lon, _headingDeg, speedMps, _tightMarginMin
            );
            _waterSummary = ResupplyCore.computeNearbySummary(
                _stops, ResupplyCore.CAT_WATER, nowMin, _lat, _lon, _headingDeg, speedMps, _tightMarginMin
            );
        } else if (!_hasNavDist && _hasGpsPos) {
            var foodGps = ResupplyCore.summarizeRouteWithGps(
                _stops, ResupplyCore.CAT_FOOD, _lat, _lon, speedMps, nowMin, _tightMarginMin
            );
            var waterGps = ResupplyCore.summarizeRouteWithGps(
                _stops, ResupplyCore.CAT_WATER, _lat, _lon, speedMps, nowMin, _tightMarginMin
            );
            _foodSummary = (foodGps != null) ? foodGps : ResupplyCore.summarize(
                _stops, ResupplyCore.CAT_FOOD, _currentMile, speedMps, nowMin, _tightMarginMin
            );
            _waterSummary = (waterGps != null) ? waterGps : ResupplyCore.summarize(
                _stops, ResupplyCore.CAT_WATER, _currentMile, speedMps, nowMin, _tightMarginMin
            );
        } else {
            _foodSummary = ResupplyCore.summarize(
                _stops, ResupplyCore.CAT_FOOD, _currentMile, speedMps, nowMin, _tightMarginMin
            );
            _waterSummary = ResupplyCore.summarize(
                _stops, ResupplyCore.CAT_WATER, _currentMile, speedMps, nowMin, _tightMarginMin
            );
        }
    }

    private function defaultSpeedMps() as Float {
        var mps = _defaultSpeedMph.toFloat() * MPH_TO_MPS;
        return (mps > 1.0f) ? mps : 1.0f;
    }

    private function effectiveSpeedMps(avgSpeed as Float?) as Float {
        if (_hasMovingEma && _emaSpeedMps > MOVING_THRESHOLD_MPS) {
            return _emaSpeedMps;
        }
        if (avgSpeed != null && avgSpeed > 1.0f) {
            return avgSpeed;
        }
        return defaultSpeedMps();
    }

    private function maybePersistMile() as Void {
        var diff = _currentMile - _lastSavedMile;
        if (diff < 0.0f) {
            diff = -diff;
        }
        if (diff >= 1.0f) {
            _lastSavedMile = _currentMile;
            Storage.setValue("lastMile", _currentMile);
        }
    }

    private function persistGpsPosition() as Void {
        _hasSavedPos = true;
        _lastSavedLat = _lat;
        _lastSavedLon = _lon;
        Storage.setValue("lastLat", _lat);
        Storage.setValue("lastLon", _lon);
        if (_headingDeg >= 0 && _headingDeg <= 359) {
            Storage.setValue("lastHdg", _headingDeg);
        } else {
            Storage.deleteValue("lastHdg");
        }
    }

    private function triggerSyncSoon() as Void {
        var app = Application.getApp();
        if (app instanceof PieTownApp) {
            (app as PieTownApp).requestSyncSoon();
        }
    }

    private function isValidLatLon(lat as Float, lon as Float) as Boolean {
        return lat > -89.9f && lat < 89.9f
            && lon > -179.9f && lon < 179.9f
            && !(lat == 0.0f && lon == 0.0f);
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

    private function readStringProp(key as String, fallback as String) as String {
        var val = null;
        try {
            val = Properties.getValue(key);
        } catch (ex) {
            return fallback;
        }
        if (val instanceof String) {
            return ResupplyCore.trimString(val as String);
        }
        return fallback;
    }

    private function readBoolProp(key as String, fallback as Boolean) as Boolean {
        var val = null;
        try {
            val = Properties.getValue(key);
        } catch (ex) {
            return fallback;
        }
        if (val instanceof Boolean) {
            return val as Boolean;
        }
        return fallback;
    }

    private function readNumberProp(key as String, fallback as Number) as Number {
        var val = null;
        try {
            val = Properties.getValue(key);
        } catch (ex) {
            return fallback;
        }
        if (val instanceof Number) {
            return val as Number;
        }
        if (val instanceof Float) {
            return (val as Float).toNumber();
        }
        if (val instanceof Double) {
            return (val as Double).toNumber();
        }
        if (val instanceof String) {
            var n = (val as String).toNumber();
            if (n != null) {
                return n;
            }
        }
        return fallback;
    }

    private function readFloatProp(key as String, fallback as Float) as Float {
        var val = null;
        try {
            val = Properties.getValue(key);
        } catch (ex) {
            return fallback;
        }
        if (val instanceof Float) {
            return val as Float;
        }
        if (val instanceof Number) {
            return (val as Number).toFloat();
        }
        if (val instanceof Double) {
            return (val as Double).toFloat();
        }
        if (val instanceof String) {
            var f = (val as String).toFloat();
            if (f != null) {
                return f;
            }
        }
        return fallback;
    }
}
