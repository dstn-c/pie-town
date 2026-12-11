import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRide } from "../../src/state/RideContext.tsx";
import { fetchCatalog, type CatalogEntry } from "../../src/sync/api.ts";
import type { LoadProgress } from "../../src/sync/loader.ts";
import { CARD_SHADOW, FONTS, RADIUS, SPACE } from "../../src/theme/tokens.ts";

export default function RoutesScreen() {
  const {
    colors,
    savedRoutes,
    activeRoute,
    selectRoute,
    removeRoute,
    importGpx,
    importFromCatalog,
    syncActiveFixes,
  } = useRide();

  const [progress, setProgress] = useState<LoadProgress | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const loadCatalog = async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      setCatalog(await fetchCatalog());
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : "Could not load catalog");
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    void loadCatalog();
  }, []);

  const handlePickGpx = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/gpx+xml", "application/xml", "text/xml", "*/*"],
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      setBusyMessage(`Reading ${asset.name}...`);
      const text = await new File(asset.uri).text();
      await importGpx(text, asset.name, (p) => {
        setProgress(p);
        if (p.stage === "tiles") {
          setBusyMessage(`Downloading stop squares (${p.done}/${p.total})...`);
        } else {
          setBusyMessage(`Preparing route (${p.stage})...`);
        }
      });
      setBusyMessage(null);
      setProgress(null);
      router.push("/");
    } catch (e) {
      setBusyMessage(null);
      setProgress(null);
      Alert.alert("GPX import failed", e instanceof Error ? e.message : String(e));
    }
  };

  const handleCatalogImport = async (entry: CatalogEntry) => {
    try {
      setBusyMessage(`Downloading ${entry.name}...`);
      await importFromCatalog(entry);
      setBusyMessage(null);
      router.push("/");
    } catch (e) {
      setBusyMessage(null);
      Alert.alert("Download failed", e instanceof Error ? e.message : String(e));
    }
  };

  const handleRefreshFixes = async () => {
    try {
      setBusyMessage("Refreshing community fixes...");
      await syncActiveFixes();
      setBusyMessage(null);
    } catch (e) {
      setBusyMessage(null);
      Alert.alert("Sync failed", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: colors.paper }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.pageTitle, { color: colors.ink }]}>Your routes</Text>

      <View style={[styles.card, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <Text style={[styles.cardTitle, { color: colors.ink }]}>Add a GPX route</Text>
        <Text style={[styles.helpText, { color: colors.inkMuted }]}>
          Pie Town finds every resupply stop within a kilometer on your phone from public stop squares. Your GPX never leaves your device.
        </Text>
        <Pressable
          disabled={Boolean(busyMessage)}
          style={[styles.primaryBtn, { backgroundColor: colors.crust }]}
          onPress={handlePickGpx}
        >
          <Text style={[styles.primaryBtnText, { color: colors.onCrust }]}>Pick GPX file</Text>
        </Pressable>
        {busyMessage ? (
          <View style={styles.busyRow}>
            <ActivityIndicator color={colors.crust} />
            <Text style={[styles.helpText, { color: colors.inkMuted }]}>
              {busyMessage}
              {progress && progress.total > 1 ? ` (${Math.round((progress.done / progress.total) * 100)}%)` : ""}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: colors.ink }]}>Saved offline</Text>
        {activeRoute ? (
          <Pressable onPress={handleRefreshFixes} disabled={Boolean(busyMessage)}>
            <Text style={[styles.linkText, { color: colors.crust }]}>Refresh fixes</Text>
          </Pressable>
        ) : null}
      </View>

      {savedRoutes.length === 0 ? (
        <Text style={[styles.helpText, { color: colors.inkMuted }]}>No routes saved on this phone yet.</Text>
      ) : (
        <View style={[styles.groupedList, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
          {savedRoutes.map((r, idx) => {
            const isActive = activeRoute?.meta.id === r.id;
            return (
              <View
                key={r.id}
                style={[
                  styles.listRow,
                  idx > 0 && { borderTopWidth: 1, borderTopColor: colors.line },
                  isActive && { backgroundColor: colors.sunken },
                ]}
              >
                <Pressable
                  style={{ flex: 1, gap: 3 }}
                  onPress={async () => {
                    await selectRoute(r.id);
                    router.push("/");
                  }}
                >
                  <Text style={[styles.routeName, { color: colors.ink }]}>
                    {r.name} {isActive ? "· ACTIVE" : ""}
                  </Text>
                  <Text style={[styles.routeMeta, { color: colors.inkMuted }]}>
                    {r.lengthMi} mi · {r.stopCount} stops · {r.source.toUpperCase()}
                    {r.fixesCount > 0 ? ` · ${r.fixesCount} fixes` : ""}
                  </Text>
                  {r.uncoveredCells.length > 0 ? (
                    <Text style={{ fontFamily: FONTS.sans, color: colors.tight, fontSize: 12 }}>
                      {r.uncoveredCells.length} map square(s) outside current extracts
                    </Text>
                  ) : null}
                </Pressable>
                <Pressable
                  onPress={() =>
                    Alert.alert("Remove route?", `Delete ${r.name} from this device?`, [
                      { text: "Cancel", style: "cancel" },
                      { text: "Delete", style: "destructive", onPress: () => void removeRoute(r.id) },
                    ])
                  }
                >
                  <Text style={{ fontFamily: FONTS.sansSemi, color: colors.closed, fontSize: 13 }}>Delete</Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      )}

      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: colors.ink }]}>Pie Town catalog</Text>
        <Pressable onPress={loadCatalog} disabled={catalogLoading}>
          <Text style={[styles.linkText, { color: colors.crust }]}>
            {catalogLoading ? "Loading..." : "Reload"}
          </Text>
        </Pressable>
      </View>

      {catalogError ? (
        <View style={[styles.banner, { backgroundColor: colors.closedSoft, borderColor: colors.closed }]}>
          <Text style={{ fontFamily: FONTS.sans, color: colors.ink, fontSize: 13 }}>{catalogError}</Text>
        </View>
      ) : null}

      {catalog.length > 0 ? (
        <View style={[styles.groupedList, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
          {catalog.map((entry, idx) => (
            <Pressable
              key={entry.id}
              disabled={Boolean(busyMessage)}
              onPress={() => handleCatalogImport(entry)}
              style={[styles.listRow, idx > 0 && { borderTopWidth: 1, borderTopColor: colors.line }]}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[styles.routeName, { color: colors.ink }]}>{entry.name}</Text>
                <Text style={[styles.routeMeta, { color: colors.inkMuted }]}>
                  {entry.stops} stops
                  {entry.lastStopMile ? ` · ${entry.lastStopMile} mi` : ""} · v{entry.version} (
                  {Math.round(entry.bytes / 1024)} KB)
                </Text>
              </View>
              <Text style={{ fontFamily: FONTS.sansBold, color: colors.crust, fontSize: 13 }}>Download</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: SPACE[4], gap: SPACE[3], paddingBottom: SPACE[8] },
  pageTitle: { fontFamily: FONTS.display, fontSize: 28, lineHeight: 34 },
  card: {
    padding: SPACE[4],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    gap: SPACE[2],
  },
  cardTitle: { fontFamily: FONTS.display, fontSize: 21, lineHeight: 26 },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: SPACE[2],
  },
  sectionTitle: { fontFamily: FONTS.display, fontSize: 21, lineHeight: 26 },
  helpText: { fontFamily: FONTS.sans, fontSize: 14, lineHeight: 20 },
  linkText: { fontFamily: FONTS.sansBold, fontSize: 14 },
  primaryBtn: {
    height: 44,
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
    marginTop: SPACE[1],
  },
  primaryBtnText: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  busyRow: { flexDirection: "row", alignItems: "center", gap: SPACE[2], marginTop: SPACE[1] },
  groupedList: {
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    overflow: "hidden",
  },
  listRow: {
    paddingHorizontal: SPACE[4],
    paddingVertical: SPACE[3],
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
  },
  routeName: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  routeMeta: { fontFamily: FONTS.mono, fontSize: 12, fontVariant: ["tabular-nums"] },
  banner: {
    padding: SPACE[3],
    borderRadius: RADIUS.md,
    borderWidth: 1,
  },
});
