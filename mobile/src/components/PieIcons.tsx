import React from "react";
import Svg, { Circle, Path } from "react-native-svg";
import type { Category } from "../core/types.ts";
import { useRide } from "../state/RideContext.tsx";

/** Exact Pie Town pie-slice mark from server/public/img/mark.svg & mark-on-dark.svg. */
export function PieMark({ size = 28 }: { size?: number }) {
  const { theme } = useRide();
  const stroke = theme === "dark" ? "#E8A15A" : "#A4520F";
  const ventStroke = theme === "dark" ? "#7A3B0A" : "#A4520F";

  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Path
        d="M30 34 L51.19 22.73 A24 24 0 1 1 37.42 11.17 Z"
        fill="#E0A800"
        stroke={stroke}
        strokeWidth={3}
        strokeLinejoin="round"
      />
      <Path
        d="M48.73 25.66 A20.5 20.5 0 1 1 34.96 14.11"
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        strokeLinecap="round"
        strokeDasharray="0.1 4.2"
      />
      <Path
        d="M34.5 28.64 L41.92 5.81 A24 24 0 0 1 55.69 17.37 Z"
        fill="#E0A800"
        stroke={stroke}
        strokeWidth={3}
        strokeLinejoin="round"
      />
      <Path
        d="M42.18 9.63 A20.5 20.5 0 0 1 51.88 17.78"
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        strokeLinecap="round"
        strokeDasharray="0.1 4.2"
      />
      <Path
        d="M22 30 L26 26 M21 40 L25 36 M30 42 L34 38"
        fill="none"
        stroke={ventStroke}
        strokeWidth={2.4}
        strokeLinecap="round"
      />
    </Svg>
  );
}

/** Exact category icons from server/public/img/{food,water,lodging,bike}.svg. */
export function CategoryIcon({
  category,
  size = 14,
  color,
}: {
  category: Category;
  size?: number;
  color: string;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {category === "food" && (
        <>
          <Path
            d="M7 3v8M5 3v4a2 2 0 0 0 4 0V3M7 11v10"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M17 21V3c-2.2 1.2-3 3.6-3 6.5V13h3"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {category === "water" && (
        <>
          <Path
            d="M12 3.5c3.2 4 5.5 7.2 5.5 10a5.5 5.5 0 0 1-11 0c0-2.8 2.3-6 5.5-10z"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M9.5 14.5a2.6 2.6 0 0 0 2.5 2.5"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {category === "lodging" && (
        <>
          <Path
            d="M3 20 12 5l9 15z"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M12 5v15M9.5 20 12 15l2.5 5"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Path
            d="M2 20h20"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {category === "bike" && (
        <>
          <Circle cx="6" cy="16" r="3.5" stroke={color} strokeWidth={1.75} />
          <Circle cx="18" cy="16" r="3.5" stroke={color} strokeWidth={1.75} />
          <Path
            d="M6 16l4-7h5l3 7M10 9 8.5 6.5H7M15 9l-1.5-3H16M12 16l3-7"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </Svg>
  );
}

export function VerifiedCheckIcon({ size = 14, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 12.5l4.5 4.5L19 7.5"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
