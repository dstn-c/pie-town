import { Fraunces_600SemiBold } from "@expo-google-fonts/fraunces";
import { IBMPlexMono_400Regular, IBMPlexMono_500Medium } from "@expo-google-fonts/ibm-plex-mono";
import {
  PublicSans_400Regular,
  PublicSans_600SemiBold,
  PublicSans_700Bold,
} from "@expo-google-fonts/public-sans";
import * as Linking from "expo-linking";
import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider } from "expo-router";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, StyleSheet, Text, View } from "react-native";
import "../src/sync/background.ts";
import { isIncomingFileUri, readIncomingGpx } from "../src/sync/incomingGpx.ts";
import { RideProvider, useRide } from "../src/state/RideContext.tsx";
import { FONTS, RADIUS, SPACE } from "../src/theme/tokens.ts";

export { ErrorBoundary } from "expo-router";

export const unstable_settings = {
  anchor: "(tabs)",
};

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Fraunces_600SemiBold,
    PublicSans_400Regular,
    PublicSans_600SemiBold,
    PublicSans_700Bold,
    IBMPlexMono_400Regular,
    IBMPlexMono_500Medium,
  });

  useEffect(() => {
    if (fontError) throw fontError;
  }, [fontError]);

  return (
    <RideProvider>
      <RootLayoutNav fontsLoaded={fontsLoaded} />
    </RideProvider>
  );
}

function RootLayoutNav({ fontsLoaded }: { fontsLoaded: boolean }) {
  const { ready, theme, colors, importGpx } = useRide();
  const incomingUrl = Linking.useLinkingURL();
  const handledUrlsRef = useRef(new Set<string>());
  const [importingLabel, setImportingLabel] = useState<string | null>(null);

  useEffect(() => {
    if (ready && fontsLoaded) {
      SplashScreen.hideAsync();
    }
  }, [ready, fontsLoaded]);

  useEffect(() => {
    if (!ready || !fontsLoaded || !isIncomingFileUri(incomingUrl)) return;
    if (handledUrlsRef.current.has(incomingUrl)) return;
    handledUrlsRef.current.add(incomingUrl);

    let cancelled = false;
    (async () => {
      try {
        setImportingLabel("Reading shared GPX...");
        const gpx = await readIncomingGpx(incomingUrl);
        if (!gpx || cancelled) return;
        await importGpx(gpx.text, gpx.name, (p) => {
          if (cancelled) return;
          if (p.stage === "tiles") {
            setImportingLabel(`Downloading stop squares (${p.done}/${p.total})...`);
          } else {
            setImportingLabel(`Preparing ${gpx.name} (${p.stage})...`);
          }
        });
        if (!cancelled) {
          try {
            Linking.clearInitialURL();
          } catch {
            // ignore on runtimes without clearInitialURL
          }
          setImportingLabel(null);
          router.replace("/");
        }
      } catch (e) {
        if (!cancelled) {
          setImportingLabel(null);
          Alert.alert("Could not import GPX", e instanceof Error ? e.message : String(e));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ready, fontsLoaded, incomingUrl, importGpx]);

  if (!fontsLoaded) return null;

  const navTheme =
    theme === "dark"
      ? {
          ...DarkTheme,
          colors: {
            ...DarkTheme.colors,
            primary: colors.crust,
            background: colors.paper,
            card: colors.surface,
            text: colors.ink,
            border: colors.line,
          },
        }
      : {
          ...DefaultTheme,
          colors: {
            ...DefaultTheme.colors,
            primary: colors.crust,
            background: colors.paper,
            card: colors.surface,
            text: colors.ink,
            border: colors.line,
          },
        };

  return (
    <ThemeProvider value={navTheme}>
      <StatusBar style={theme === "dark" ? "light" : "dark"} />
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="modal" options={{ presentation: "modal", title: "About Pie Town" }} />
      </Stack>
      {importingLabel ? (
        <View style={styles.importOverlay}>
          <View style={[styles.importCard, { backgroundColor: colors.surface, borderColor: colors.line }]}>
            <ActivityIndicator color={colors.crust} />
            <Text style={[styles.importText, { color: colors.ink }]}>{importingLabel}</Text>
          </View>
        </View>
      ) : null}
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  importOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(43, 32, 22, 0.35)",
    alignItems: "center",
    justifyContent: "center",
    padding: SPACE[4],
  },
  importCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    padding: SPACE[4],
    borderRadius: RADIUS.lg,
    borderWidth: 1,
  },
  importText: {
    fontFamily: FONTS.sansSemi,
    fontSize: 14,
  },
});
