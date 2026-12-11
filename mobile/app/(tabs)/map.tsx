import { router } from "expo-router";
import React, { useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Callout, Marker, Polyline, type LatLng, type Region } from "react-native-maps";
import { CategoryTag } from "../../src/components/CategoryTag.tsx";
import { StatusBadge } from "../../src/components/StatusBadge.tsx";
import { StopDetailModal } from "../../src/components/StopDetailModal.tsx";
import { METERS_PER_MILE, type AheadLine, type Category, type OpenState, type PoiStatus } from "../../src/core/types.ts";
import { buildRoute, pointAtAlong, simplifyIndices } from "../../src/prep/index.ts";
import { useRide } from "../../src/state/RideContext.tsx";
import { CARD_SHADOW, FONTS, RADIUS, SPACE } from "../../src/theme/tokens.ts";

type FilterKind = "all" | Category;

const MAX_MAP_STOPS = 40;
const DETOUR_LINE_MIN_M = 100;

function regionForPoints(coords: readonly LatLng[]): Region | undefined {
  if (coords.length === 0) return undefined;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of coords) {
    if (c.latitude < minLat) minLat = c.latitude;
    if (c.latitude > maxLat) maxLat = c.latitude;
    if (c.longitude < minLon) minLon = c.longitude;
    if (c.longitude > maxLon) maxLon = c.longitude;
  }
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLon + maxLon) / 2,
    latitudeDelta: Math.max(0.05, (maxLat - minLat) * 1.25),
    longitudeDelta: Math.max(0.05, (maxLon - minLon) * 1.25),
  };
}

export default function MapScreen() {
  const { colors, activeRoute, currentRouteM, aheadLines, snapGpsOnce } = useRide();
  const mapRef = useRef<MapView | null>(null);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [selectedStop, setSelectedStop] = useState<PoiStatus | null>(null);
  const [previewLine, setPreviewLine] = useState<AheadLine | null>(null);

  const routeObj = useMemo(() => {
    if (!activeRoute || activeRoute.track.length < 2) return null;
    return buildRoute(activeRoute.track.map(([lat, lon, ele]) => ({ lat, lon, ele })));
  }, [activeRoute]);

  const routeCoords: LatLng[] = useMemo(() => {
    if (!routeObj) return [];
    // Simplify for smooth native map rendering on ultra routes like Tour Divide.
    let tol = 25;
    let indices = simplifyIndices(routeObj.points, tol);
    while (indices.length > 1500 && tol < 2000) {
      tol *= 2;
      indices = simplifyIndices(routeObj.points, tol);
    }
    return indices.map((i) => ({
      latitude: routeObj.points[i].lat,
      longitude: routeObj.points[i].lon,
    }));
  }, [routeObj]);

  const currentCoord: LatLng | null = useMemo(() => {
    if (!routeObj) return null;
    const pt = pointAtAlong(routeObj, currentRouteM);
    return { latitude: pt.lat, longitude: pt.lon };
  }, [routeObj, currentRouteM]);

  const visibleStops = useMemo(() => {
    return aheadLines
      .filter((item) => filter === "all" || item.kinds.toLowerCase().includes(filter))
      .slice(0, MAX_MAP_STOPS);
  }, [aheadLines, filter]);

  const detourLines = useMemo(() => {
    if (!routeObj) return [];
    return visibleStops
      .filter((s) => s.detourM > DETOUR_LINE_MIN_M)
      .map((s) => {
        const snap = pointAtAlong(routeObj, s.routeM);
        return {
          id: s.poiId,
          coords: [
            { latitude: snap.lat, longitude: snap.lon },
            { latitude: s.lat, longitude: s.lon },
          ] as LatLng[],
        };
      });
  }, [routeObj, visibleStops]);

  const initialRegion = useMemo(() => {
    if (currentCoord) {
      return {
        latitude: currentCoord.latitude,
        longitude: currentCoord.longitude,
        latitudeDelta: 0.6,
        longitudeDelta: 0.6,
      };
    }
    if (routeCoords.length > 0) return regionForPoints(routeCoords);
    return regionForPoints(visibleStops.map((s) => ({ latitude: s.lat, longitude: s.lon })));
  }, [currentCoord, routeCoords, visibleStops]);

  const pinColor = (state: OpenState): string => {
    switch (state) {
      case "OPEN":
        return colors.open;
      case "TIGHT":
        return colors.tight;
      case "CLOSED":
        return colors.closed;
      default:
        return colors.unknown;
    }
  };

  const fitAll = () => {
    const coords =
      routeCoords.length > 0
        ? routeCoords
        : visibleStops.map((s) => ({ latitude: s.lat, longitude: s.lon }));
    if (coords.length > 0) {
      mapRef.current?.fitToCoordinates(coords, {
        edgePadding: { top: 80, right: 40, bottom: 110, left: 40 },
        animated: true,
      });
    }
  };

  const centerOnMile = () => {
    const target =
      currentCoord ??
      (visibleStops[0] ? { latitude: visibleStops[0].lat, longitude: visibleStops[0].lon } : null);
    if (!target) return;
    mapRef.current?.animateToRegion(
      {
        latitude: target.latitude,
        longitude: target.longitude,
        latitudeDelta: 0.35,
        longitudeDelta: 0.35,
      },
      350,
    );
  };

  if (!activeRoute) {
    return (
      <View style={[styles.emptyContainer, { backgroundColor: colors.paper }]}>
        <Text style={[styles.emptyTitle, { color: colors.ink }]}>No route on map</Text>
        <Text style={[styles.emptyBody, { color: colors.inkMuted }]}>
          Import a GPX or download a route from the catalog to see the track, upcoming resupply pins, and detour lines.
        </Text>
        <Pressable
          style={[styles.primaryBtn, { backgroundColor: colors.crust }]}
          onPress={() => router.push("/routes")}
        >
          <Text style={[styles.primaryBtnText, { color: colors.onCrust }]}>Choose or Import Route</Text>
        </Pressable>
      </View>
    );
  }

  if (Platform.OS === "web") {
    return (
      <View style={[styles.emptyContainer, { backgroundColor: colors.paper }]}>
        <Text style={[styles.emptyTitle, { color: colors.ink }]}>Native Map Only</Text>
        <Text style={[styles.emptyBody, { color: colors.inkMuted }]}>
          Open Pie Town on iOS or Android (Expo Go or development build) to view the interactive map.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={initialRegion}
        showsUserLocation={false}
        showsCompass
      >
        {routeCoords.length >= 2 ? (
          <Polyline coordinates={routeCoords} strokeColor={colors.trail} strokeWidth={4} />
        ) : null}

        {detourLines.map((d) => (
          <Polyline
            key={`detour-${d.id}`}
            coordinates={d.coords}
            strokeColor={colors.filling}
            strokeWidth={3}
            lineDashPattern={[6, 4]}
          />
        ))}

        {currentCoord ? (
          <Marker
            coordinate={currentCoord}
            title={`Mile ${(currentRouteM / METERS_PER_MILE).toFixed(1)}`}
            description={activeRoute.meta.name}
            pinColor={colors.crust}
          />
        ) : null}

        {visibleStops.map((item) => (
          <Marker
            key={item.poiId}
            coordinate={{ latitude: item.lat, longitude: item.lon }}
            pinColor={pinColor(item.state)}
            onPress={() => setPreviewLine(item)}
          >
            <Callout onPress={() => setSelectedStop(item.status)}>
              <View style={styles.callout}>
                <Text style={styles.calloutTitle}>{item.fullName}</Text>
                {item.town ? (
                  <Text style={styles.calloutTown}>
                    {item.town} · mi {item.status.poi.routeMile.toFixed(1)}
                  </Text>
                ) : null}
                <Text style={styles.calloutSub}>
                  {item.stateLabel} · {item.distance} · in {item.inTime} ({item.eta})
                </Text>
                <Text style={styles.calloutHint}>Tap for hours & Maps</Text>
              </View>
            </Callout>
          </Marker>
        ))}
      </MapView>

      <View style={styles.topOverlay}>
        <View style={[styles.topCard, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
          <Text style={[styles.routeName, { color: colors.ink }]} numberOfLines={1}>
            {activeRoute.meta.name} · mi {(currentRouteM / METERS_PER_MILE).toFixed(1)}
          </Text>
          <View style={styles.filterRow}>
            {(["all", "food", "water", "lodging", "bike"] as const).map((k) => {
              const selected = filter === k;
              return (
                <Pressable
                  key={k}
                  onPress={() => setFilter(k)}
                  style={[
                    styles.filterChip,
                    {
                      backgroundColor: selected ? colors.crustSoft : colors.sunken,
                      borderColor: selected ? colors.crust : colors.line,
                    },
                  ]}
                >
                  <Text
                    style={{
                      fontFamily: FONTS.sansBold,
                      fontSize: 10,
                      color: selected ? colors.crust : colors.inkMuted,
                    }}
                  >
                    {k.toUpperCase()}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>

      <View style={styles.bottomOverlay}>
        {previewLine ? (
          <Pressable
            onPress={() => setSelectedStop(previewLine.status)}
            style={[styles.previewCard, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}
          >
            <View style={{ flex: 1, gap: 4 }}>
              <View style={styles.previewTop}>
                <CategoryTag category={previewLine.category} />
                {previewLine.town ? (
                  <Text style={[styles.previewTown, { color: colors.crust }]} numberOfLines={1}>
                    {previewLine.town}
                  </Text>
                ) : null}
                <Text style={[styles.previewMile, { color: colors.inkMuted }]}>
                  {previewLine.town ? "· " : ""}mi {previewLine.status.poi.routeMile.toFixed(1)}
                  {previewLine.detourM > 50 ? ` · +${previewLine.detourM}m` : ""}
                </Text>
              </View>
              <Text style={[styles.previewTitle, { color: colors.ink }]} numberOfLines={1}>
                {previewLine.fullName}
              </Text>
              <Text style={[styles.previewMeta, { color: colors.inkMuted }]}>
                {previewLine.distance} · in {previewLine.inTime} ({previewLine.eta})
                {previewLine.detail ? ` · ${previewLine.detail}` : ""}
              </Text>
            </View>
            <View style={{ alignItems: "flex-end", gap: 6 }}>
              <StatusBadge state={previewLine.state} compact />
              <Text style={[styles.detailsLink, { color: colors.crust }]}>Details →</Text>
            </View>
          </Pressable>
        ) : null}

        <View style={styles.controlsRow}>
          {activeRoute.track.length >= 2 ? (
            <Pressable
              style={[styles.ctrlBtn, CARD_SHADOW, { backgroundColor: colors.crustSoft, borderColor: colors.crust }]}
              onPress={async () => {
                await snapGpsOnce();
                centerOnMile();
              }}
            >
              <Text style={[styles.ctrlText, { color: colors.crust }]}>Locate me</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={[styles.ctrlBtn, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}
            onPress={centerOnMile}
          >
            <Text style={[styles.ctrlText, { color: colors.ink }]}>Center Mile</Text>
          </Pressable>
          <Pressable
            style={[styles.ctrlBtn, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}
            onPress={fitAll}
          >
            <Text style={[styles.ctrlText, { color: colors.ink }]}>Fit Route</Text>
          </Pressable>
        </View>
      </View>

      <StopDetailModal status={selectedStop} onClose={() => setSelectedStop(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  emptyContainer: {
    flex: 1,
    padding: SPACE[6],
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE[3],
  },
  emptyTitle: { fontFamily: FONTS.display, fontSize: 24, lineHeight: 30 },
  emptyBody: { fontFamily: FONTS.sans, fontSize: 15, textAlign: "center", lineHeight: 22 },
  primaryBtn: {
    paddingHorizontal: SPACE[4],
    height: 44,
    borderRadius: RADIUS.md,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  topOverlay: {
    position: "absolute",
    top: SPACE[2],
    left: SPACE[3],
    right: SPACE[3],
  },
  topCard: {
    padding: SPACE[2],
    paddingHorizontal: SPACE[3],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    gap: SPACE[2],
  },
  routeName: {
    fontFamily: FONTS.monoMed,
    fontSize: 12,
    fontVariant: ["tabular-nums"],
  },
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[1] },
  filterChip: {
    paddingHorizontal: SPACE[2],
    paddingVertical: 4,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  bottomOverlay: {
    position: "absolute",
    bottom: SPACE[3],
    left: SPACE[3],
    right: SPACE[3],
    gap: SPACE[2],
  },
  previewCard: {
    padding: SPACE[3],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
  },
  previewTop: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[1] },
  previewTown: { fontFamily: FONTS.sansSemi, fontSize: 12 },
  previewMile: { fontFamily: FONTS.monoMed, fontSize: 12, fontVariant: ["tabular-nums"] },
  previewTitle: { fontFamily: FONTS.sansSemi, fontSize: 15 },
  previewMeta: { fontFamily: FONTS.sans, fontSize: 12 },
  detailsLink: { fontFamily: FONTS.sansBold, fontSize: 12 },
  controlsRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: SPACE[2],
  },
  ctrlBtn: {
    paddingHorizontal: SPACE[3],
    paddingVertical: 8,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  ctrlText: { fontFamily: FONTS.sansSemi, fontSize: 12 },
  callout: { maxWidth: 220, gap: 2 },
  calloutTitle: { fontWeight: "700", fontSize: 14 },
  calloutTown: { fontSize: 12, fontWeight: "600", color: "#A4520F" },
  calloutSub: { fontSize: 12 },
  calloutHint: { fontSize: 11, color: "#A4520F", fontWeight: "600", marginTop: 2 },
});
