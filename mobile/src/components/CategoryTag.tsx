import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Category } from "../core/types.ts";
import { useRide } from "../state/RideContext.tsx";
import { FONTS, RADIUS, SPACE } from "../theme/tokens.ts";
import { CategoryIcon } from "./PieIcons.tsx";

const LABELS: Record<Category, string> = {
  food: "Food",
  water: "Water",
  lodging: "Lodging",
  bike: "Bike",
};

/** Mirrors `.pt-tag` from server/public/css/site.css. */
export function CategoryTag({ category }: { category: Category }) {
  const { colors } = useRide();
  return (
    <View style={[styles.tag, { borderColor: colors.line }]}>
      <CategoryIcon category={category} size={13} color={colors.inkMuted} />
      <Text style={[styles.text, { color: colors.inkMuted }]}>{LABELS[category]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[1],
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: 1,
    borderRadius: RADIUS.sm,
  },
  text: {
    fontFamily: FONTS.sansBold,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
});
