import { StyleSheet, Text, View } from "react-native";
import { CategoryTag } from "../src/components/CategoryTag.tsx";
import { StatusBadge } from "../src/components/StatusBadge.tsx";
import { useRide } from "../src/state/RideContext.tsx";
import { CARD_SHADOW, FONTS, RADIUS, SPACE } from "../src/theme/tokens.ts";

export default function ModalScreen() {
  const { colors } = useRide();

  return (
    <View style={[styles.container, { backgroundColor: colors.paper }]}>
      <View style={[styles.card, CARD_SHADOW, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <Text style={[styles.eyebrow, { color: colors.crust }]}>RESUPPLY STATUS</Text>
        <Text style={[styles.title, { color: colors.ink }]}>How Pie Town reads stops</Text>
        <Text style={[styles.body, { color: colors.inkMuted }]}>
          ETAs use your rolling 45-minute moving pace plus remaining climbing along the route, checked in each stop's own time zone.
        </Text>
        <View style={styles.row}>
          <StatusBadge state="OPEN" />
          <Text style={[styles.legend, { color: colors.ink }]}>Open on arrival with margin to spare</Text>
        </View>
        <View style={styles.row}>
          <StatusBadge state="TIGHT" />
          <Text style={[styles.legend, { color: colors.ink }]}>Closes soon after your ETA</Text>
        </View>
        <View style={styles.row}>
          <StatusBadge state="CLOSED" />
          <Text style={[styles.legend, { color: colors.ink }]}>Closed on arrival; shows next opening</Text>
        </View>
        <View style={styles.row}>
          <StatusBadge state="UNKNOWN" />
          <Text style={[styles.legend, { color: colors.ink }]}>No recorded hours — Pie Town never guesses</Text>
        </View>

        <Text style={[styles.eyebrow, { color: colors.crust, marginTop: SPACE[2] }]}>CATEGORIES</Text>
        <View style={styles.tags}>
          <CategoryTag category="food" />
          <CategoryTag category="water" />
          <CategoryTag category="lodging" />
          <CategoryTag category="bike" />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: SPACE[4] },
  card: {
    padding: SPACE[4],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    gap: SPACE[3],
  },
  eyebrow: {
    fontFamily: FONTS.sansBold,
    fontSize: 11,
    letterSpacing: 0.9,
  },
  title: { fontFamily: FONTS.display, fontSize: 22, lineHeight: 28 },
  body: { fontFamily: FONTS.sans, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  legend: { flex: 1, fontFamily: FONTS.sans, fontSize: 13 },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: SPACE[2] },
});
