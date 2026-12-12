import React, { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { formatApproachAlert, getApproachDistanceOptions } from "../../src/core/approach.ts";
import { useRide } from "../../src/state/RideContext.tsx";
import { clearTileCache, getTileCacheStats } from "../../src/sync/cache.ts";
import {
  requestAlertPermissions,
  sendApproachNotification,
  sendStopUpdateNotification,
} from "../../src/sync/notifications.ts";
import { CARD_SHADOW, FONTS, RADIUS, SPACE } from "../../src/theme/tokens.ts";

function OptionGroup<T extends string | number>({
  title,
  options,
  value,
  onSelect,
}: {
  title: string;
  options: Array<{ label: string; value: T }>;
  value: T;
  onSelect: (v: T) => void;
}) {
  const { colors } = useRide();
  return (
    <View style={[styles.card, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
      <Text style={[styles.label, { color: colors.ink }]}>{title}</Text>
      <View style={styles.chipRow}>
        {options.map((opt) => {
          const selected = opt.value === value;
          return (
            <Pressable
              key={String(opt.value)}
              onPress={() => onSelect(opt.value)}
              style={[
                styles.chip,
                {
                  backgroundColor: selected ? colors.crustSoft : colors.sunken,
                  borderColor: selected ? colors.crust : colors.line,
                },
              ]}
            >
              <Text
                style={{
                  fontFamily: FONTS.sansSemi,
                  color: selected ? colors.crust : colors.ink,
                  fontSize: 13,
                }}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export default function SettingsScreen() {
  const { colors, settings, updateSettings, aheadLines, activeRoute, rematchActiveCorridor } = useRide();
  const [cacheStats, setCacheStats] = useState<{ tileCount: number; totalBytes: number }>({
    tileCount: 0,
    totalBytes: 0,
  });
  const [togglingAlerts, setTogglingAlerts] = useState(false);
  const [selectingApproach, setSelectingApproach] = useState(false);
  const [corridorStatus, setCorridorStatus] = useState<string | null>(null);

  const handleSelectCorridor = async (corridorM: number) => {
    await updateSettings({ corridorM });
    if (activeRoute?.meta.source === "gpx") {
      setCorridorStatus("Updating stops along active route…");
      try {
        const count = await rematchActiveCorridor(corridorM);
        await refreshStats();
        if (count !== null) {
          setCorridorStatus(`Updated ${activeRoute.meta.name}: ${count} stops matched.`);
        } else {
          setCorridorStatus(null);
        }
      } catch {
        setCorridorStatus("Saved corridor. Re-import or refresh when online to fetch wider squares.");
      }
    } else {
      setCorridorStatus(null);
    }
  };

  const handleSelectApproachAlert = async (approachAlertM: number) => {
    if (selectingApproach) return;
    if (approachAlertM <= 0) {
      await updateSettings({ approachAlertM: 0 });
      return;
    }
    setSelectingApproach(true);
    try {
      const granted = await requestAlertPermissions();
      if (!granted) {
        Alert.alert(
          "Notifications disabled",
          "Allow notifications in system settings to receive approaching stop alerts on your phone and bike computer.",
        );
        return;
      }
      await updateSettings({ approachAlertM });
    } finally {
      setSelectingApproach(false);
    }
  };

  const handleTestApproachAlert = async () => {
    const granted = await requestAlertPermissions();
    if (!granted) {
      Alert.alert(
        "Notifications disabled",
        "Allow notifications in system settings to test approaching stop alerts.",
      );
      return;
    }
    const sample = aheadLines[0] ? formatApproachAlert(aheadLines[0], settings.imperial) : null;
    const title = sample ? sample.title : "Casey's (Eureka, KS)";
    const body = sample
      ? sample.body
      : settings.imperial
        ? "4.8 mi · OPEN till 23:00 (ETA 18:45)"
        : "7.7 km · OPEN till 23:00 (ETA 18:45)";
    const sent = await sendApproachNotification("test", title, body);
    if (!sent) {
      Alert.alert(
        "Could not send notification",
        "Local notifications aren't available in this runtime. Try on iOS/Android Expo Go or a development build.",
      );
    }
  };

  const handleToggleAlerts = async (next: boolean) => {
    if (togglingAlerts) return;
    if (!next) {
      await updateSettings({ alertsEnabled: false });
      return;
    }
    setTogglingAlerts(true);
    try {
      const granted = await requestAlertPermissions();
      if (!granted) {
        Alert.alert(
          "Notifications disabled",
          "Allow notifications in system settings to receive alerts when upcoming stops change.",
        );
        return;
      }
      await updateSettings({ alertsEnabled: true });
    } finally {
      setTogglingAlerts(false);
    }
  };

  const handleTestAlert = async () => {
    const granted = await requestAlertPermissions();
    if (!granted) {
      Alert.alert(
        "Notifications disabled",
        "Allow notifications in system settings to test local alerts.",
      );
      return;
    }
    const sample = aheadLines[0];
    const title = sample ? `${sample.fullName} updated` : "Pie-O-Neer updated";
    const body = sample
      ? `Hours updated: CLOSED at ${sample.eta} ETA (test alert)`
      : "Now CLOSED at 16:30 ETA (test alert)";
    const sent = await sendStopUpdateNotification(title, body);
    if (!sent) {
      Alert.alert(
        "Could not send notification",
        "Local notifications aren't available in this runtime. Try on iOS/Android Expo Go or a development build.",
      );
    }
  };
  const refreshStats = async () => {
    setCacheStats(await getTileCacheStats());
  };

  useEffect(() => {
    void refreshStats();
  }, []);

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: colors.paper }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.pageTitle, { color: colors.ink }]}>Settings & offline</Text>

      <OptionGroup
        title="Position & GPS tracking"
        value={settings.gpsMode}
        onSelect={(gpsMode) => void updateSettings({ gpsMode })}
        options={[
          { label: "Manual / 1-Tap GPS", value: "manual" },
          { label: "Battery Saver (60s)", value: "saver" },
          { label: "Active GPS (15s)", value: "active" },
        ]}
      />

      <OptionGroup
        title="Distance units"
        value={settings.imperial ? "mi" : "km"}
        onSelect={(v) => void updateSettings({ imperial: v === "mi" })}
        options={[
          { label: "Miles (mi)", value: "mi" },
          { label: "Kilometers (km)", value: "km" },
        ]}
      />

      <OptionGroup
        title="Tight closing margin"
        value={settings.tightMarginMin}
        onSelect={(tightMarginMin) => void updateSettings({ tightMarginMin })}
        options={[
          { label: "15 min", value: 15 },
          { label: "30 min", value: 30 },
          { label: "45 min", value: 45 },
          { label: "60 min", value: 60 },
        ]}
      />

      <View style={[styles.card, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <Text style={[styles.label, { color: colors.ink }]}>Search corridor (off-route distance)</Text>
        <View style={styles.chipRow}>
          {(settings.imperial
            ? [
                { label: "0.3 mi", value: 500 },
                { label: "0.6 mi", value: 1000 },
                { label: "1.2 mi", value: 2000 },
                { label: "3.1 mi", value: 5000 },
              ]
            : [
                { label: "0.5 km", value: 500 },
                { label: "1 km", value: 1000 },
                { label: "2 km", value: 2000 },
                { label: "5 km", value: 5000 },
              ]
          ).map((opt) => {
            const selected = opt.value === settings.corridorM;
            return (
              <Pressable
                key={String(opt.value)}
                onPress={() => void handleSelectCorridor(opt.value)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? colors.crustSoft : colors.sunken,
                    borderColor: selected ? colors.crust : colors.line,
                  },
                ]}
              >
                <Text
                  style={{
                    fontFamily: FONTS.sansSemi,
                    color: selected ? colors.crust : colors.ink,
                    fontSize: 13,
                  }}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[styles.sub, { color: colors.inkMuted }]}>
          {corridorStatus ??
            "How far off-route to load stops for GPX routes (re-matches your active GPX route automatically). Catalog routes keep their curated stop list."}
        </Text>
      </View>

      <OptionGroup
        title="Default flat speed (before 10m moving pace)"
        value={Math.round(settings.defaultSpeedMps * 10)}
        onSelect={(v) => void updateSettings({ defaultSpeedMps: v / 10 })}
        options={[
          { label: "7 mph", value: Math.round(7 * 0.44704 * 10) },
          { label: "9 mph", value: Math.round(4.0 * 10) },
          { label: "11 mph", value: Math.round(11 * 0.44704 * 10) },
          { label: "13 mph", value: Math.round(13 * 0.44704 * 10) },
        ]}
      />

      <OptionGroup
        title="Appearance"
        value={settings.themePreference}
        onSelect={(themePreference) => void updateSettings({ themePreference })}
        options={[
          { label: "Auto", value: "auto" },
          { label: "Daylight", value: "light" },
          { label: "Night", value: "dark" },
        ]}
      />

      <View style={[styles.card, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <Text style={[styles.label, { color: colors.ink }]}>Approaching stop alerts</Text>
        <Text style={[styles.sub, { color: colors.inkMuted }]}>
          Fires a compact phone alert as you approach food or water — mirrors to COROS DURA, Wahoo, or smartwatches over Bluetooth, offline.
        </Text>
        <View style={styles.chipRow}>
          {getApproachDistanceOptions(settings.imperial).map((opt) => {
            const selected = opt.value === settings.approachAlertM;
            return (
              <Pressable
                key={String(opt.value)}
                disabled={selectingApproach}
                onPress={() => void handleSelectApproachAlert(opt.value)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? colors.crustSoft : colors.sunken,
                    borderColor: selected ? colors.crust : colors.line,
                  },
                ]}
              >
                <Text
                  style={{
                    fontFamily: FONTS.sansSemi,
                    color: selected ? colors.crust : colors.ink,
                    fontSize: 13,
                  }}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          style={[styles.testBtn, { borderColor: colors.control, backgroundColor: colors.sunken }]}
          onPress={() => void handleTestApproachAlert()}
        >
          <Text style={{ fontFamily: FONTS.sansSemi, color: colors.ink, fontSize: 13 }}>
            Send test approach alert
          </Text>
        </Pressable>
      </View>

      <View style={[styles.card, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <View style={styles.switchRow}>
          <View style={styles.switchTextCol}>
            <Text style={[styles.label, { color: colors.ink }]}>Updated stop alerts (background)</Text>
            <Text style={[styles.sub, { color: colors.inkMuted }]}>
              Periodically refreshes rider fixes on device and notifies you locally if an upcoming stop changes or closes.
            </Text>
          </View>
          <Switch
            value={settings.alertsEnabled}
            onValueChange={(v) => void handleToggleAlerts(v)}
            disabled={togglingAlerts}
            trackColor={{ false: colors.line, true: colors.crust }}
            thumbColor={colors.surface}
            accessibilityLabel="Updated stop alerts (background)"
          />
        </View>
        <Pressable
          style={[styles.testBtn, { borderColor: colors.control, backgroundColor: colors.sunken }]}
          onPress={() => void handleTestAlert()}
        >
          <Text style={{ fontFamily: FONTS.sansSemi, color: colors.ink, fontSize: 13 }}>
            Send test notification
          </Text>
        </Pressable>
      </View>

      <View style={[styles.card, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <Text style={[styles.label, { color: colors.ink }]}>Offline stop map cache</Text>
        <Text style={[styles.sub, { color: colors.inkMuted }]}>
          {cacheStats.tileCount} map squares cached ({(cacheStats.totalBytes / 1024).toFixed(0)} KB). Squares refresh automatically after 7 days or when rebuilt.
        </Text>
        <Pressable
          style={[styles.dangerBtn, { borderColor: colors.closed }]}
          onPress={() =>
            Alert.alert(
              "Clear tile cache?",
              "Saved routes keep their matched stops, but new GPX imports will re-download squares.",
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Clear",
                  style: "destructive",
                  onPress: async () => {
                    await clearTileCache();
                    await refreshStats();
                  },
                },
              ],
            )
          }
        >
          <Text style={{ fontFamily: FONTS.sansSemi, color: colors.closed }}>Clear cached map squares</Text>
        </Pressable>
      </View>

      <Text style={[styles.attribution, { color: colors.inkMuted }]}>
        Stop data © OpenStreetMap contributors (ODbL), plus fixes from Pie Town riders. Named for Pie Town, New Mexico.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: SPACE[4], gap: SPACE[3], paddingBottom: SPACE[8] },
  pageTitle: { fontFamily: FONTS.display, fontSize: 28, lineHeight: 34 },
  card: {
    padding: SPACE[3],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    gap: SPACE[2],
  },
  label: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  sub: { fontFamily: FONTS.sans, fontSize: 13, lineHeight: 19 },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: SPACE[3] },
  switchTextCol: { flex: 1, gap: 4 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] },
  chip: {
    paddingHorizontal: SPACE[3],
    paddingVertical: 8,
    borderRadius: RADIUS.md,
    borderWidth: 1,
  },
  dangerBtn: {
    height: 40,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: SPACE[1],
  },
  testBtn: {
    height: 38,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: SPACE[1],
  },
  attribution: {
    fontFamily: FONTS.sans,
    textAlign: "center",
    fontSize: 12,
    lineHeight: 18,
    paddingVertical: SPACE[3],
  },
});
