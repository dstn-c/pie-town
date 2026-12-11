import { Link, Tabs } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { PieMark } from "../../src/components/PieIcons.tsx";
import { useRide } from "../../src/state/RideContext.tsx";
import { FONTS, SPACE } from "../../src/theme/tokens.ts";

function BrandHeaderTitle() {
  const { colors } = useRide();
  return (
    <View style={styles.brand}>
      <PieMark size={28} />
      <Text style={[styles.brandText, { color: colors.ink }]}>Pie Town</Text>
    </View>
  );
}

export default function TabLayout() {
  const { colors } = useRide();

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.crust,
        tabBarInactiveTintColor: colors.inkMuted,
        tabBarLabelStyle: {
          fontFamily: FONTS.sansSemi,
          fontSize: 11,
        },
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.line,
        },
        headerStyle: {
          backgroundColor: colors.paper,
          borderBottomWidth: 1,
          borderBottomColor: colors.line,
        },
        headerTintColor: colors.ink,
        headerTitleAlign: "left",
        headerTitle: () => <BrandHeaderTitle />,
        headerRight: () => (
          <Link href="/modal" asChild>
            <Pressable style={{ marginRight: SPACE[4], padding: 4 }}>
              <Text style={[styles.legendLink, { color: colors.inkMuted }]}>Legend</Text>
            </Pressable>
          </Link>
        ),
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Resupply",
          tabBarIcon: ({ color }) => (
            <SymbolView
              name={{ ios: "fork.knife", android: "restaurant", web: "restaurant" }}
              tintColor={color}
              size={22}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="map"
        options={{
          title: "Map",
          tabBarIcon: ({ color }) => (
            <SymbolView
              name={{ ios: "map", android: "map", web: "map" }}
              tintColor={color}
              size={22}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="routes"
        options={{
          title: "Routes",
          tabBarIcon: ({ color }) => (
            <SymbolView
              name={{ ios: "point.topleft.down.to.point.bottomright.curvepath", android: "route", web: "route" }}
              tintColor={color}
              size={22}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Settings",
          tabBarIcon: ({ color }) => (
            <SymbolView
              name={{ ios: "slider.horizontal.3", android: "tune", web: "tune" }}
              tintColor={color}
              size={22}
            />
          ),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
  },
  brandText: {
    fontFamily: FONTS.display,
    fontSize: 21,
    lineHeight: 26,
    letterSpacing: -0.2,
  },
  legendLink: {
    fontFamily: FONTS.sansSemi,
    fontSize: 13,
  },
});
