import { router } from "expo-router";
import React, { useMemo, useState } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { CategoryTag } from "../../src/components/CategoryTag.tsx";
import { CategoryIcon, VerifiedCheckIcon } from "../../src/components/PieIcons.tsx";
import { StatusBadge } from "../../src/components/StatusBadge.tsx";
import { StopDetailModal } from "../../src/components/StopDetailModal.tsx";
import {
  METERS_PER_MILE,
  type AheadLine,
  type Category,
  type CategorySummary,
  type PoiStatus,
} from "../../src/core/types.ts";
import { useRide } from "../../src/state/RideContext.tsx";
import { CARD_SHADOW, FONTS, RADIUS, SPACE } from "../../src/theme/tokens.ts";

type FilterKind = "all" | Category;

function OutlookCard({
  category,
  summary,
  onPressStop,
}: {
  category: Category;
  summary: CategorySummary | null;
  onPressStop: (lineName: string) => void;
}) {
  const { colors } = useRide();
  const primary = summary?.nextOpen ?? summary?.nearest ?? null;
  const showWarning = summary?.nearest && summary.nextOpen && summary.nearest.name !== summary.nextOpen.name;

  return (
    <Pressable
      onPress={() => primary && onPressStop(primary.name)}
      style={[styles.outlookCard, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}
    >
      <View style={styles.outlookHeader}>
        <View style={styles.outlookKind}>
          <CategoryIcon category={category} size={14} color={colors.crust} />
          <Text style={[styles.outlookLabel, { color: colors.inkMuted }]}>{summary?.label ?? category}</Text>
        </View>
        {primary ? <StatusBadge state={primary.state} compact /> : null}
      </View>

      {primary ? (
        <>
          <Text style={[styles.outlookName, { color: colors.ink }]} numberOfLines={1}>
            {primary.name}
          </Text>
          {primary.town ? (
            <Text style={[styles.outlookTown, { color: colors.crust }]} numberOfLines={1}>
              {primary.town}
            </Text>
          ) : null}
          <Text style={[styles.outlookMeta, { color: colors.ink }]}>
            {primary.distance} · {primary.eta}
          </Text>
          {primary.detail ? (
            <Text style={[styles.outlookSub, { color: colors.inkMuted }]} numberOfLines={1}>
              {primary.detail}
            </Text>
          ) : null}
          {showWarning && summary?.nearest ? (
            <Text style={[styles.outlookSub, { color: colors.closed }]} numberOfLines={1}>
              Nearest ({summary.nearest.name}) {summary.nearest.stateLabel}
            </Text>
          ) : null}
          {summary?.ifClosed ? (
            <Text style={[styles.outlookSub, { color: colors.inkMuted }]} numberOfLines={1}>
              If closed → {summary.ifClosed.name} ({summary.ifClosed.distance})
            </Text>
          ) : null}
        </>
      ) : (
        <Text style={[styles.outlookEmpty, { color: colors.inkMuted }]}>None ahead</Text>
      )}
    </Pressable>
  );
}

/** Sample card matching the pie-town-routes.pages.dev home page before a route is loaded. */
function EmptyHero() {
  const { colors } = useRide();

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: colors.paper }]}
      contentContainerStyle={styles.heroContainer}
    >
      <Text style={[styles.eyebrow, { color: colors.crust }]}>FOR BIKEPACKERS</Text>
      <Text style={[styles.heroTitle, { color: colors.ink }]}>
        Know which stops will be open when you get there.
      </Text>
      <Text style={[styles.heroBody, { color: colors.inkMuted }]}>
        Load any GPX or a Pie Town route to see the food, water, lodging and bike shops along it, with their hours, and which ones will still be open at your pace — offline, out where you need it.
      </Text>

      <View style={styles.heroActions}>
        <Pressable
          style={[styles.primaryBtn, { backgroundColor: colors.crust }]}
          onPress={() => router.push("/routes")}
        >
          <Text style={[styles.primaryBtnText, { color: colors.onCrust }]}>Choose or Import Route</Text>
        </Pressable>
        <Pressable
          style={[styles.secondaryBtn, { backgroundColor: colors.surface, borderColor: colors.control }]}
          onPress={() => router.push("/modal")}
        >
          <Text style={[styles.secondaryBtnText, { color: colors.ink }]}>Status Legend</Text>
        </Pressable>
      </View>

      <View style={[styles.stopsCard, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <View style={styles.sampleRow}>
          <View style={styles.sampleTop}>
            <Text style={[styles.stopName, { color: colors.ink }]}>Pie-O-Neer</Text>
            <StatusBadge state="TIGHT" suffix="closes 16:00" compact />
          </View>
          <View style={styles.mileLine}>
            <Text style={[styles.stopTown, { color: colors.crust }]}>Pie Town, NM</Text>
            <Text style={[styles.stopMile, { color: colors.inkMuted }]}>· mi 2,291.4</Text>
          </View>
          <View style={styles.metaRow}>
            <CategoryTag category="food" />
            <Text style={[styles.hoursMono, { color: colors.ink }]}>Th-Su 08:00-16:00</Text>
            <View style={styles.sourceRow}>
              <VerifiedCheckIcon size={13} color={colors.trail} />
              <Text style={[styles.sourceText, { color: colors.trail }]}>Called by a rider</Text>
            </View>
          </View>
        </View>

        <View style={[styles.sampleRow, { borderTopWidth: 1, borderTopColor: colors.line }]}>
          <View style={styles.sampleTop}>
            <Text style={[styles.stopName, { color: colors.ink }]}>Toaster House</Text>
            <StatusBadge state="OPEN" compact />
          </View>
          <View style={styles.mileLine}>
            <Text style={[styles.stopTown, { color: colors.crust }]}>Pie Town, NM</Text>
            <Text style={[styles.stopMile, { color: colors.inkMuted }]}>· mi 2,291.6</Text>
          </View>
          <View style={styles.metaRow}>
            <CategoryTag category="lodging" />
            <Text style={[styles.hoursMono, { color: colors.ink }]}>24/7</Text>
            <Text style={[styles.sourceText, { color: colors.inkMuted }]}>From OpenStreetMap</Text>
          </View>
        </View>

        <View style={[styles.sampleRow, { borderTopWidth: 1, borderTopColor: colors.line }]}>
          <View style={styles.sampleTop}>
            <Text style={[styles.stopName, { color: colors.ink }]}>Spring</Text>
            <StatusBadge state="UNKNOWN" compact />
          </View>
          <View style={styles.mileLine}>
            <Text style={[styles.stopTown, { color: colors.crust }]}>Catron County, NM</Text>
            <Text style={[styles.stopMile, { color: colors.inkMuted }]}>· mi 2,358.9</Text>
          </View>
          <View style={styles.metaRow}>
            <CategoryTag category="water" />
            <Text style={[styles.sourceText, { color: colors.inkMuted }]}>No hours · treat before drinking</Text>
          </View>
        </View>
      </View>

      <Text style={[styles.sampleNote, { color: colors.inkMuted }]}>
        Example only: what stops near Pie Town, New Mexico look like on the Tour Divide.
      </Text>
    </ScrollView>
  );
}

export default function ResupplyScreen() {
  const {
    colors,
    settings,
    activeRoute,
    currentRouteM,
    setManualMile,
    snapGpsOnce,
    plannerNowMs,
    setPlannerNowMs,
    plannerSpeedMps,
    setPlannerSpeedMps,
    pace,
    gpsStatus,
    foodSummary,
    waterSummary,
    aheadLines,
    routeLengthMi,
  } = useRide();

  const [filter, setFilter] = useState<FilterKind>("all");
  const [search, setSearch] = useState("");
  const [showControls, setShowControls] = useState(false);
  const [mileInput, setMileInput] = useState("");
  const [selectedStop, setSelectedStop] = useState<PoiStatus | null>(null);

  const currentMile = currentRouteM / METERS_PER_MILE;
  const speedMph = pace.flatSpeedMps / 0.44704;

  const filteredAhead = useMemo(() => {
    const q = search.trim().toLowerCase();
    return aheadLines.filter((item) => {
      if (filter !== "all" && !item.kinds.toLowerCase().includes(filter)) return false;
      if (
        q &&
        !item.fullName.toLowerCase().includes(q) &&
        !item.kinds.toLowerCase().includes(q) &&
        !(item.town ?? "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [aheadLines, filter, search]);

  const openByName = (name: string) => {
    const found = aheadLines.find((l) => l.name === name);
    if (found) setSelectedStop(found.status);
  };

  if (!activeRoute) {
    return <EmptyHero />;
  }

  const renderAheadRow = ({ item, index }: { item: AheadLine; index: number }) => {
    const categories = item.kinds.toLowerCase().split(" ").filter(Boolean) as Category[];
    const src = item.status.poi.hoursSource;
    const isVerified = src !== null && src !== "osm";
    const isFirst = index === 0;
    const isLast = index === filteredAhead.length - 1;

    return (
      <Pressable
        onPress={() => setSelectedStop(item.status)}
        style={[
          styles.ptStopRow,
          {
            backgroundColor: colors.surface,
            borderColor: colors.line,
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderTopWidth: isFirst ? 1 : 1,
            borderBottomWidth: isLast ? 1 : 0,
            borderTopLeftRadius: isFirst ? RADIUS.lg : 0,
            borderTopRightRadius: isFirst ? RADIUS.lg : 0,
            borderBottomLeftRadius: isLast ? RADIUS.lg : 0,
            borderBottomRightRadius: isLast ? RADIUS.lg : 0,
          },
        ]}
      >
        <View style={styles.sampleTop}>
          <Text style={[styles.stopName, { color: colors.ink }]} numberOfLines={1}>
            {item.fullName}
          </Text>
          <StatusBadge state={item.state} compact />
        </View>

        <View style={styles.mileLine}>
          {item.town ? (
            <Text style={[styles.stopTown, { color: colors.crust }]} numberOfLines={1}>
              {item.town}
            </Text>
          ) : null}
          <Text style={[styles.stopMile, { color: colors.inkMuted }]}>
            {item.town ? "· " : ""}mi {item.status.poi.routeMile.toFixed(1)}
          </Text>
          <Text style={[styles.rowMeta, { color: colors.inkMuted }]}>
            · {item.distance} · in {item.inTime} ({item.eta})
            {item.detourM > 50 ? ` · +${item.detourM}m` : ""}
          </Text>
        </View>

        <View style={styles.metaRow}>
          {categories.map((cat) => (
            <CategoryTag key={cat} category={cat} />
          ))}
          {item.status.poi.hours ? (
            <Text style={[styles.hoursMono, { color: colors.ink }]} numberOfLines={1}>
              {item.status.poi.hours}
            </Text>
          ) : null}
          {item.detail ? (
            <Text style={[styles.sourceText, { color: colors.inkMuted }]}>{item.detail}</Text>
          ) : null}
          {isVerified ? (
            <View style={styles.sourceRow}>
              <VerifiedCheckIcon size={13} color={colors.trail} />
              <Text style={[styles.sourceText, { color: colors.trail }]}>Verified</Text>
            </View>
          ) : null}
        </View>
      </Pressable>
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.paper }]}>
      <FlatList
        data={filteredAhead}
        keyExtractor={(item) => item.poiId}
        renderItem={renderAheadRow}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          <View style={{ gap: SPACE[3], marginBottom: SPACE[2] }}>
            <Pressable
              onPress={() => setShowControls((v) => !v)}
              style={[styles.statusBar, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={[styles.routeTitle, { color: colors.ink }]} numberOfLines={1}>
                  {activeRoute.meta.name}
                </Text>
                <Text style={[styles.routeSub, { color: colors.inkMuted }]}>
                  mi {currentMile.toFixed(1)} / {routeLengthMi.toFixed(0)} · {speedMph.toFixed(1)} mph (
                  {plannerSpeedMps ? "PLAN" : pace.source.toUpperCase()}) ·{" "}
                  {gpsStatus.active
                    ? gpsStatus.onRoute === false
                      ? `OFF ROUTE (${gpsStatus.offRouteM ?? "?"}m)`
                      : "GPS LIVE"
                    : "MANUAL"}
                </Text>
              </View>
              <Text style={[styles.editLink, { color: colors.crust }]}>
                {showControls ? "Hide" : "Mile / Plan"}
              </Text>
            </Pressable>

            {showControls ? (
              <View style={[styles.plannerBox, { backgroundColor: colors.sunken, borderColor: colors.line }]}>
                <Text style={[styles.plannerTitle, { color: colors.ink }]}>Position & Planner</Text>
                <View style={styles.chipRow}>
                  {activeRoute.track.length >= 2 ? (
                    <Pressable
                      style={[styles.stepBtn, { backgroundColor: colors.crustSoft, borderColor: colors.crust }]}
                      onPress={() => void snapGpsOnce()}
                    >
                      <Text style={[styles.btnSmallText, { color: colors.crust }]}>Locate me</Text>
                    </Pressable>
                  ) : null}
                  {[-10, -1, 1, 10].map((delta) => (
                    <Pressable
                      key={delta}
                      style={[styles.stepBtn, { backgroundColor: colors.surface, borderColor: colors.control }]}
                      onPress={() => setManualMile(Math.max(0, currentMile + delta))}
                    >
                      <Text style={[styles.btnSmallText, { color: colors.ink }]}>
                        {delta > 0 ? `+${delta}` : delta} mi
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <View style={styles.inputRow}>
                  <TextInput
                    value={mileInput}
                    onChangeText={setMileInput}
                    keyboardType="decimal-pad"
                    placeholder={`Jump to mile (0-${Math.round(routeLengthMi)})`}
                    placeholderTextColor={colors.inkMuted}
                    style={[
                      styles.input,
                      { backgroundColor: colors.surface, borderColor: colors.control, color: colors.ink },
                    ]}
                  />
                  <Pressable
                    style={[styles.applyBtn, { backgroundColor: colors.crust }]}
                    onPress={() => {
                      const val = Number(mileInput);
                      if (Number.isFinite(val) && val >= 0) {
                        setManualMile(val);
                        setMileInput("");
                      }
                    }}
                  >
                    <Text style={[styles.applyBtnText, { color: colors.onCrust }]}>Go</Text>
                  </Pressable>
                </View>

                <Text style={[styles.plannerSub, { color: colors.inkMuted }]}>Simulated departure offset</Text>
                <View style={styles.chipRow}>
                  {[
                    { label: "Now", hrs: null },
                    { label: "+4h", hrs: 4 },
                    { label: "+12h", hrs: 12 },
                    { label: "+24h", hrs: 24 },
                  ].map((opt) => {
                    const active = opt.hrs === null ? plannerNowMs === null : plannerNowMs !== null;
                    return (
                      <Pressable
                        key={opt.label}
                        style={[
                          styles.stepBtn,
                          {
                            backgroundColor: opt.hrs === null && active ? colors.crustSoft : colors.surface,
                            borderColor: colors.control,
                          },
                        ]}
                        onPress={() =>
                          setPlannerNowMs(opt.hrs === null ? null : Date.now() + opt.hrs * 3600_000)
                        }
                      >
                        <Text style={[styles.btnSmallText, { color: colors.ink }]}>{opt.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.plannerSub, { color: colors.inkMuted }]}>Simulated flat speed</Text>
                <View style={styles.chipRow}>
                  {[
                    { label: "Live", mps: null },
                    { label: "7 mph", mps: 7 * 0.44704 },
                    { label: "9 mph", mps: 9 * 0.44704 },
                    { label: "12 mph", mps: 12 * 0.44704 },
                  ].map((opt) => {
                    const selected =
                      opt.mps === null
                        ? plannerSpeedMps === null
                        : plannerSpeedMps !== null && Math.abs(plannerSpeedMps - opt.mps) < 0.05;
                    return (
                      <Pressable
                        key={opt.label}
                        style={[
                          styles.stepBtn,
                          {
                            backgroundColor: selected ? colors.crustSoft : colors.surface,
                            borderColor: selected ? colors.crust : colors.control,
                          },
                        ]}
                        onPress={() => setPlannerSpeedMps(opt.mps)}
                      >
                        <Text style={[styles.btnSmallText, { color: colors.ink }]}>{opt.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            <View style={styles.outlookGrid}>
              <OutlookCard category="food" summary={foodSummary} onPressStop={openByName} />
              <OutlookCard category="water" summary={waterSummary} onPressStop={openByName} />
            </View>

            <View style={styles.filterSection}>
              <Text style={[styles.sectionHeading, { color: colors.ink }]}>Stops ahead</Text>
              <View style={styles.chipRow}>
                {(["all", "food", "water", "lodging", "bike"] as const).map((k) => {
                  const selected = filter === k;
                  return (
                    <Pressable
                      key={k}
                      onPress={() => setFilter(k)}
                      style={[
                        styles.filterChip,
                        {
                          backgroundColor: selected ? colors.crustSoft : colors.surface,
                          borderColor: selected ? colors.crust : colors.line,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          fontFamily: FONTS.sansBold,
                          color: selected ? colors.crust : colors.inkMuted,
                          fontSize: 11,
                          letterSpacing: 0.6,
                        }}
                      >
                        {k.toUpperCase()}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder="Filter by stop or town..."
                placeholderTextColor={colors.inkMuted}
                style={[
                  styles.searchInput,
                  { backgroundColor: colors.surface, borderColor: colors.control, color: colors.ink },
                ]}
              />
            </View>
          </View>
        }
        ListEmptyComponent={
          <View style={[styles.stopsCard, { backgroundColor: colors.surface, borderColor: colors.line }]}>
            <Text style={[styles.emptyList, { color: colors.inkMuted }]}>
              No matching stops ahead of mile {currentMile.toFixed(1)}.
            </Text>
          </View>
        }
      />

      <StopDetailModal status={selectedStop} onClose={() => setSelectedStop(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  heroContainer: {
    padding: SPACE[4],
    paddingTop: SPACE[6],
    paddingBottom: SPACE[8],
    gap: SPACE[3],
  },
  eyebrow: {
    fontFamily: FONTS.sansBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  heroTitle: {
    fontFamily: FONTS.display,
    fontSize: 34,
    lineHeight: 39,
    letterSpacing: -0.4,
  },
  heroBody: {
    fontFamily: FONTS.sans,
    fontSize: 16,
    lineHeight: 24,
  },
  heroActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: SPACE[2],
    marginTop: SPACE[1],
    marginBottom: SPACE[2],
  },
  primaryBtn: {
    height: 44,
    paddingHorizontal: SPACE[4],
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  secondaryBtn: {
    height: 44,
    paddingHorizontal: SPACE[4],
    borderRadius: RADIUS.md,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  stopsCard: {
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    overflow: "hidden",
  },
  sampleRow: {
    padding: SPACE[3],
    gap: 5,
  },
  ptStopRow: {
    padding: SPACE[3],
    gap: 4,
  },
  sampleTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: SPACE[2],
  },
  stopName: {
    flex: 1,
    fontFamily: FONTS.sansSemi,
    fontSize: 16,
    lineHeight: 22,
  },
  mileLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
  },
  stopTown: {
    fontFamily: FONTS.sansSemi,
    fontSize: 13,
    lineHeight: 18,
  },
  stopMile: {
    fontFamily: FONTS.monoMed,
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  rowMeta: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    lineHeight: 18,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: SPACE[2],
    marginTop: 2,
  },
  hoursMono: {
    fontFamily: FONTS.mono,
    fontSize: 13,
    lineHeight: 18,
  },
  sourceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  sourceText: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    lineHeight: 18,
  },
  sampleNote: {
    fontFamily: FONTS.sans,
    fontSize: 13,
    lineHeight: 18,
  },
  listContent: {
    padding: SPACE[3],
    paddingBottom: SPACE[8],
  },
  statusBar: {
    padding: SPACE[3],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
  },
  routeTitle: { fontFamily: FONTS.display, fontSize: 19, lineHeight: 24 },
  routeSub: { fontFamily: FONTS.monoMed, fontSize: 12, fontVariant: ["tabular-nums"] },
  editLink: { fontFamily: FONTS.sansBold, fontSize: 13 },
  plannerBox: {
    padding: SPACE[3],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    gap: SPACE[2],
  },
  plannerTitle: { fontFamily: FONTS.display, fontSize: 17 },
  plannerSub: { fontFamily: FONTS.sansSemi, fontSize: 12, marginTop: 2 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] },
  stepBtn: {
    paddingHorizontal: SPACE[2],
    paddingVertical: 7,
    borderRadius: RADIUS.md,
    borderWidth: 1,
  },
  btnSmallText: { fontFamily: FONTS.sansSemi, fontSize: 13 },
  inputRow: { flexDirection: "row", gap: SPACE[2] },
  input: {
    flex: 1,
    height: 40,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    paddingHorizontal: SPACE[3],
    fontFamily: FONTS.mono,
    fontSize: 14,
  },
  applyBtn: {
    paddingHorizontal: SPACE[4],
    height: 40,
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
  },
  applyBtnText: { fontFamily: FONTS.sansSemi, fontSize: 14 },
  outlookGrid: { flexDirection: "row", gap: SPACE[2] },
  outlookCard: {
    flex: 1,
    padding: SPACE[3],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    gap: 3,
  },
  outlookHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 2,
  },
  outlookKind: { flexDirection: "row", alignItems: "center", gap: 4 },
  outlookLabel: {
    fontFamily: FONTS.sansBold,
    fontSize: 11,
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  outlookName: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  outlookTown: { fontFamily: FONTS.sansSemi, fontSize: 12 },
  outlookMeta: { fontFamily: FONTS.monoMed, fontSize: 13, fontVariant: ["tabular-nums"] },
  outlookSub: { fontFamily: FONTS.sans, fontSize: 12 },
  outlookEmpty: { fontFamily: FONTS.sans, fontSize: 13, paddingVertical: SPACE[2] },
  filterSection: { gap: SPACE[2], marginTop: 2 },
  sectionHeading: { fontFamily: FONTS.display, fontSize: 21, lineHeight: 26 },
  filterChip: {
    paddingHorizontal: SPACE[2],
    paddingVertical: 6,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  searchInput: {
    height: 40,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    paddingHorizontal: SPACE[3],
    fontFamily: FONTS.sans,
    fontSize: 14,
  },
  emptyList: {
    textAlign: "center",
    padding: SPACE[6],
    fontFamily: FONTS.sans,
    fontSize: 14,
  },
});
