import type { Confidence, ConfidenceLevel, HoursSource } from "./types.ts";

const MS_PER_DAY = 86_400_000;

export function sourceWeight(source: HoursSource | null): number {
  switch (source) {
    case "phone_call":
      return 1.0;
    case "community_sheet":
      return 0.75;
    case "rider_report":
      return 0.6;
    case "osm":
      return 0.45;
    default:
      return 0.0;
  }
}

/**
 * Days between `verifiedAt` (YYYY-MM-DD) and `asOfDate` (YYYY-MM-DD), both local to the POI's zone.
 */
export function ageFactor(verifiedAt: string | null, asOfDate: string): number {
  if (!verifiedAt) return 0.6;
  const vMs = Date.parse(`${verifiedAt}T00:00:00Z`);
  const aMs = Date.parse(`${asOfDate}T00:00:00Z`);
  if (!Number.isFinite(vMs) || !Number.isFinite(aMs)) return 0.6;
  const days = Math.round((aMs - vMs) / MS_PER_DAY);
  if (days <= 30) return 1.0;
  if (days <= 90) return 0.85;
  if (days <= 365) return 0.65;
  return 0.4;
}

export function confidenceOf(source: HoursSource | null, verifiedAt: string | null, asOfDate: string): Confidence {
  const score = sourceWeight(source) * ageFactor(verifiedAt, asOfDate);
  let level: ConfidenceLevel;
  if (score >= 0.7) level = "HIGH";
  else if (score >= 0.4) level = "MEDIUM";
  else if (score > 0) level = "LOW";
  else level = "NONE";
  return { score, level };
}
