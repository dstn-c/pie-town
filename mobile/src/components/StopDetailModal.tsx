import React from "react";
import { Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ResupplySummary } from "../core/planner.ts";
import type { PoiStatus } from "../core/types.ts";
import { useRide } from "../state/RideContext.tsx";
import { DEFAULT_BASE_URL } from "../sync/api.ts";
import { FONTS, RADIUS, SPACE } from "../theme/tokens.ts";
import { CategoryTag } from "./CategoryTag.tsx";
import { VerifiedCheckIcon } from "./PieIcons.tsx";
import { StatusBadge } from "./StatusBadge.tsx";

const SOURCE_LABELS: Record<string, string> = {
  phone_call: "Called by a rider",
  community_sheet: "Community sheet",
  rider_report: "Rider report",
  osm: "From OpenStreetMap",
};

export function StopDetailModal({
  status,
  onClose,
}: {
  status: PoiStatus | null;
  onClose: () => void;
}) {
  const { colors, settings, currentRouteM, plannerNowMs } = useRide();
  if (!status) return null;

  const { poi } = status;
  const nowMs = plannerNowMs ?? Date.now();
  const aheadM = Math.max(0, poi.routeM - currentRouteM) + poi.detourM;
  const distStr = ResupplySummary.distance(aheadM, settings.imperial);
  const etaStr = ResupplySummary.time(status.etaMs, nowMs, poi.tz);
  const inStr = ResupplySummary.duration(status.etaMs - nowMs);
  const isVerified = poi.hoursSource && poi.hoursSource !== "osm";
  const sourceText = poi.hoursSource ? SOURCE_LABELS[poi.hoursSource] ?? poi.hoursSource : "No hours source";

  const openMaps = () => {
    const label = encodeURIComponent(poi.name);
    const url =
      Platform.OS === "ios"
        ? `http://maps.apple.com/?ll=${poi.lat},${poi.lon}&q=${label}`
        : `geo:${poi.lat},${poi.lon}?q=${poi.lat},${poi.lon}(${label})`;
    void Linking.openURL(url);
  };

  const callPhone = () => {
    if (!poi.phone) return;
    void Linking.openURL(`tel:${poi.phone.replace(/[^+\d]/g, "")}`);
  };

  const openFixPage = () => {
    const stopId = poi.id.replace(/#p\d+$/, "");
    void Linking.openURL(
      `${DEFAULT_BASE_URL}/my/?stop=${encodeURIComponent(stopId)}&lat=${poi.lat}&lon=${poi.lon}`,
    );
  };

  return (
    <Modal visible={Boolean(status)} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={styles.backdropDismiss}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close stop details"
        />
        <View style={[styles.sheet, { backgroundColor: colors.surface, borderColor: colors.line }]}>
          <View style={styles.header}>
            <View style={{ flex: 1, gap: 6 }}>
              <View style={styles.tagRow}>
                <CategoryTag category={poi.category} />
                <Text style={[styles.mileMono, { color: colors.inkMuted }]}>
                  mi {poi.routeMile.toFixed(1)}
                  {poi.detourM > 20 ? ` · +${poi.detourM} m` : ""}
                </Text>
              </View>
              <Text style={[styles.title, { color: colors.ink }]}>{poi.name}</Text>
              {poi.town ? (
                <Text style={[styles.townLabel, { color: colors.crust }]}>{poi.town}</Text>
              ) : null}
            </View>
            <StatusBadge state={status.state} />
          </View>

          <ScrollView style={styles.body} contentContainerStyle={{ gap: SPACE[3] }}>
            <View style={[styles.card, { backgroundColor: colors.sunken }]}>
              <Text style={[styles.rowLabel, { color: colors.inkMuted }]}>PREDICTED ARRIVAL</Text>
              <Text style={[styles.rowValue, { color: colors.ink }]}>
                {distStr} ahead · in {inStr} ({etaStr} local)
              </Text>
              <Text style={[styles.subValue, { color: colors.inkMuted }]}>
                {poi.tz}
                {status.closesAtMs !== null
                  ? ` · closes ${ResupplySummary.time(status.closesAtMs, status.etaMs, poi.tz)}`
                  : ""}
                {status.opensAtMs !== null
                  ? ` · opens ${ResupplySummary.time(status.opensAtMs, status.etaMs, poi.tz)}`
                  : ""}
              </Text>
            </View>

            <View style={[styles.card, { backgroundColor: colors.sunken }]}>
              <Text style={[styles.rowLabel, { color: colors.inkMuted }]}>LOCATION</Text>
              <Text style={[styles.rowValue, { color: colors.ink }]}>
                {poi.town ?? "Area not yet resolved"}
              </Text>
              <Text style={[styles.mono, { color: colors.inkMuted }]}>
                {poi.lat.toFixed(5)}, {poi.lon.toFixed(5)}
                {poi.detourM > 20 ? ` · +${poi.detourM} m off route` : " · on route"}
              </Text>
            </View>

            <View style={[styles.card, { backgroundColor: colors.sunken }]}>
              <Text style={[styles.rowLabel, { color: colors.inkMuted }]}>OPENING HOURS</Text>
              <Text style={[styles.mono, { color: colors.ink }]}>
                {poi.hours ?? "No hours recorded"}
              </Text>
              <View style={styles.sourceRow}>
                {isVerified ? <VerifiedCheckIcon size={14} color={colors.trail} /> : null}
                <Text style={[styles.subValue, { color: isVerified ? colors.trail : colors.inkMuted }]}>
                  {sourceText}
                  {poi.hoursVerifiedAt ? ` · ${poi.hoursVerifiedAt}` : ""}
                  {status.confidence.level !== "NONE" ? ` · ${status.confidence.level}` : ""}
                </Text>
              </View>
            </View>

            {poi.notes ? (
              <View style={[styles.card, { backgroundColor: colors.sunken }]}>
                <Text style={[styles.rowLabel, { color: colors.inkMuted }]}>NOTES</Text>
                <Text style={[styles.rowValue, { color: colors.ink }]}>{poi.notes}</Text>
              </View>
            ) : null}

            {status.comment ? (
              <View style={[styles.card, { backgroundColor: colors.sunken }]}>
                <Text style={[styles.rowLabel, { color: colors.inkMuted }]}>HOURS NOTE</Text>
                <Text style={[styles.rowValue, { color: colors.ink }]}>{status.comment}</Text>
              </View>
            ) : null}

            <View style={styles.actions}>
              <Pressable style={[styles.primaryBtn, { backgroundColor: colors.crust }]} onPress={openMaps}>
                <Text style={[styles.primaryBtnText, { color: colors.onCrust }]}>Open in Maps</Text>
              </Pressable>
              {poi.phone ? (
                <Pressable style={[styles.secondaryBtn, { borderColor: colors.control }]} onPress={callPhone}>
                  <Text style={[styles.secondaryBtnText, { color: colors.ink }]}>Call {poi.phone}</Text>
                </Pressable>
              ) : null}
              <Pressable style={[styles.secondaryBtn, { borderColor: colors.control }]} onPress={openFixPage}>
                <Text style={[styles.secondaryBtnText, { color: colors.ink }]}>Fix this stop on pie-town-routes</Text>
              </Pressable>
            </View>
          </ScrollView>

          <Pressable style={[styles.closeBtn, { borderTopColor: colors.line }]} onPress={onClose}>
            <Text style={[styles.closeText, { color: colors.crust }]}>Close</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(43, 32, 22, 0.45)",
  },
  backdropDismiss: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: RADIUS.lg,
    borderTopRightRadius: RADIUS.lg,
    borderTopWidth: 1,
    maxHeight: "85%",
    paddingTop: SPACE[4],
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[3],
    paddingHorizontal: SPACE[4],
    paddingBottom: SPACE[3],
  },
  tagRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
  },
  mileMono: {
    fontFamily: FONTS.monoMed,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
  },
  title: {
    fontFamily: FONTS.display,
    fontSize: 22,
    lineHeight: 28,
  },
  townLabel: {
    fontFamily: FONTS.sansSemi,
    fontSize: 14,
    lineHeight: 20,
  },
  body: {
    paddingHorizontal: SPACE[4],
  },
  card: {
    padding: SPACE[3],
    borderRadius: RADIUS.md,
    gap: 4,
  },
  rowLabel: {
    fontFamily: FONTS.sansBold,
    fontSize: 11,
    letterSpacing: 0.7,
  },
  rowValue: {
    fontFamily: FONTS.sansSemi,
    fontSize: 15,
    lineHeight: 22,
  },
  subValue: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    lineHeight: 18,
  },
  sourceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 2,
  },
  mono: {
    fontFamily: FONTS.mono,
    fontSize: 13,
    lineHeight: 19,
  },
  actions: {
    gap: SPACE[2],
    paddingBottom: SPACE[4],
  },
  primaryBtn: {
    height: 44,
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: {
    fontFamily: FONTS.sansSemi,
    fontSize: 15,
  },
  secondaryBtn: {
    height: 44,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: {
    fontFamily: FONTS.sansSemi,
    fontSize: 15,
  },
  closeBtn: {
    borderTopWidth: 1,
    height: 50,
    alignItems: "center",
    justifyContent: "center",
  },
  closeText: {
    fontFamily: FONTS.sansSemi,
    fontSize: 16,
  },
});
