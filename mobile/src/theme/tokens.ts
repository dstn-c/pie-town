// Design tokens mirrored from server/design/tokens.json (Daylight & Night themes).

export type ThemeMode = "light" | "dark";

export interface ThemeColors {
  paper: string;
  surface: string;
  sunken: string;
  line: string;
  control: string;
  ink: string;
  inkMuted: string;
  crust: string;
  onCrust: string;
  crustSoft: string;
  filling: string;
  trail: string;
  open: string;
  openSoft: string;
  tight: string;
  tightSoft: string;
  closed: string;
  closedSoft: string;
  unknown: string;
  unknownSoft: string;
}

export const PALETTE: Record<ThemeMode, ThemeColors> = {
  light: {
    paper: "#FBF7EF",
    surface: "#FFFFFF",
    sunken: "#F3ECDF",
    line: "#E4D9C6",
    control: "#8F7E64",
    ink: "#2B2016",
    inkMuted: "#675948",
    crust: "#A4520F",
    onCrust: "#FFFFFF",
    crustSoft: "#F7E6D2",
    filling: "#E0A800",
    trail: "#2F6A4F",
    open: "#1E7444",
    openSoft: "#E2F1E7",
    tight: "#8A5A00",
    tightSoft: "#FAEED3",
    closed: "#B42318",
    closedSoft: "#FBE3DF",
    unknown: "#5F646B",
    unknownSoft: "#ECEDEE",
  },
  dark: {
    paper: "#14191D",
    surface: "#1C2328",
    sunken: "#0F1316",
    line: "#2C353B",
    control: "#6D7C85",
    ink: "#EEF0EA",
    inkMuted: "#A6B1B8",
    crust: "#E8A15A",
    onCrust: "#1C1206",
    crustSoft: "#3B2A19",
    filling: "#E0A800",
    trail: "#86C7A2",
    open: "#5BC787",
    openSoft: "#17352A",
    tight: "#E9B650",
    tightSoft: "#3A2E12",
    closed: "#F2857A",
    closedSoft: "#3E1E1B",
    unknown: "#A3ACB2",
    unknownSoft: "#262D32",
  },
};

export const FONTS = {
  display: "Fraunces_600SemiBold",
  sans: "PublicSans_400Regular",
  sansSemi: "PublicSans_600SemiBold",
  sansBold: "PublicSans_700Bold",
  mono: "IBMPlexMono_400Regular",
  monoMed: "IBMPlexMono_500Medium",
} as const;

export const SPACE = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  6: 24,
  8: 32,
} as const;

export const RADIUS = {
  sm: 4,
  md: 8,
  lg: 14,
  pill: 999,
} as const;

export const CARD_SHADOW = {
  shadowColor: "#2B2016",
  shadowOffset: { width: 0, height: 2 },
  shadowOpacity: 0.06,
  shadowRadius: 8,
  elevation: 2,
} as const;
