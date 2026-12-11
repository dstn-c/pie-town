import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { OpenState } from "../core/types.ts";
import { useRide } from "../state/RideContext.tsx";
import { FONTS, RADIUS } from "../theme/tokens.ts";

/**
 * Mirrors `.pt-status` from server/public/css/site.css:
 * pill badge with a solid dot (OPEN / TIGHT / CLOSED) or hollow ring (UNKNOWN).
 */
export function StatusBadge({
  state,
  compact = false,
  suffix,
}: {
  state: OpenState;
  compact?: boolean;
  suffix?: string;
}) {
  const { colors } = useRide();

  const styleMap: Record<OpenState, { bg: string; fg: string; label: string }> = {
    OPEN: { bg: colors.openSoft, fg: colors.open, label: "Open" },
    TIGHT: { bg: colors.tightSoft, fg: colors.tight, label: "Tight" },
    CLOSED: { bg: colors.closedSoft, fg: colors.closed, label: "Closed" },
    UNKNOWN: { bg: colors.unknownSoft, fg: colors.unknown, label: "Unknown" },
  };

  const { bg, fg, label } = styleMap[state];
  const fullLabel = suffix ? `${label} · ${suffix}` : label;

  return (
    <View style={[styles.badge, compact && styles.compact, { backgroundColor: bg }]}>
      <View
        style={[
          styles.dot,
          state === "UNKNOWN"
            ? { borderColor: fg, borderWidth: 1.75, backgroundColor: "transparent" }
            : { backgroundColor: fg },
        ]}
      />
      <Text style={[styles.text, compact && styles.compactText, { color: fg }]}>{fullLabel}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 8,
    paddingRight: 10,
    paddingVertical: 4,
    borderRadius: RADIUS.pill,
    alignSelf: "flex-start",
  },
  compact: {
    gap: 5,
    paddingLeft: 6,
    paddingRight: 8,
    paddingVertical: 3,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  text: {
    fontFamily: FONTS.sansBold,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  compactText: {
    fontSize: 10,
    lineHeight: 13,
  },
});
