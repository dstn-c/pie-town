import { createHash } from "node:crypto";
import { checkHours, type GeoLocation } from "./opening-hours.ts";
import type { Confidence, ExtractionSource } from "./extract-hours.ts";

export type Decision = "pending" | "auto";
export type RiskTier = "high" | "spot_check" | "clean";

export interface SuggestionFields {
  hours?: string | null;
  hours_source?: string | null;
  hours_verified_at?: string | null;
  notes?: string | null;
  closed?: 0 | 1;
}

export type StopCategory = "food" | "water" | "lodging" | "bike";

export interface StopMeta {
  name: string;
  category: StopCategory;
  lat: number;
  lon: number;
  tz: string;
}

export interface SampleInput {
  stopId: string;
  proposedHours: string | null;
  existingHours?: string | null;
  closed?: boolean;
  confidence?: Confidence;
  warnings?: string[];
  sourceType?: ExtractionSource;
  website?: string;
  phone?: string | null;
  hoursVerifiedAt?: string;
  notes?: string | null;
  comment?: string | null;
  where?: GeoLocation;
  /** Optional stop metadata so batch.sql can upsert missing stops rows before suggestions. */
  name?: string;
  category?: string | null;
  lat?: number;
  lon?: number;
  tz?: string;
}

export interface SampleOptions {
  /** 1 in N clean website updates are held for human phone verification (default 5). */
  sampleEvery?: number;
  /** Optional salt to vary deterministic bucketing across batches. */
  salt?: string;
  /** Timestamp override (ISO 8601) for deterministic outputs/tests. */
  now?: string;
  /** Optional D1 users.id to attribute suggestions to (defaults to NULL). */
  userId?: number | null;
  /** When true, keep every suggestion status='pending' for /admin/ review (still flags 1-in-N call checks). */
  pendingOnly?: boolean;
}

export interface SampledSuggestion {
  stopId: string;
  decision: Decision;
  riskTier: RiskTier;
  needsHumanCallCheck: boolean;
  requiresModeratorReview: boolean;
  reasons: string[];
  bucket: number;
  sampleEvery: number;
  fields: SuggestionFields;
  fingerprint: string;
  comment: string;
  status: "pending" | "applied";
  userId: number | null;
  stopMeta: StopMeta | null;
  website: string | null;
  phone: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

export interface BatchSummary {
  total: number;
  autoCount: number;
  pendingCount: number;
  humanCallCheckCount: number;
  highRiskCount: number;
  sampleEvery: number;
}

export interface AdminBatchPayload {
  generatedAt: string;
  sampleEvery: number;
  summary: BatchSummary;
  pending: SampledSuggestion[];
  auto: SampledSuggestion[];
}

export interface StagedBatch {
  summary: BatchSummary;
  items: SampledSuggestion[];
  jsonPayload: AdminBatchPayload;
  sql: string;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Matches `server/src/suggest.ts` content fingerprint so staged suggestions
 * align with rider suggestions in D1.
 */
export function computeSuggestionFingerprint(
  stopId: string,
  fields: SuggestionFields,
): string {
  const c: Record<string, unknown> = {};
  for (const k of ["hours", "notes", "closed"] as const) {
    if (k in fields) {
      c[k] =
        k === "notes" && fields.notes
          ? fields.notes.toLowerCase().replace(/\s+/g, " ")
          : fields[k];
    }
  }
  return sha256Hex(stopId + "\n" + JSON.stringify(c, Object.keys(c).sort()));
}

function deterministicBucket(seed: string, sampleEvery: number): number {
  const digest = createHash("sha256").update(seed, "utf8").digest();
  return digest.readUInt32BE(0) % sampleEvery;
}

function buildComment(input: SampleInput, reasons: string[], needsCall: boolean): string {
  if (input.comment?.trim()) return input.comment.trim().slice(0, 300);
  const parts: string[] = [];
  if (input.sourceType) parts.push(`source=${input.sourceType}`);
  if (input.website) parts.push(`website=${input.website}`);
  if (needsCall) {
    parts.push(
      input.phone
        ? `human_call_check=true (${input.phone})`
        : "human_call_check=true (lookup phone)",
    );
  }
  if (reasons.length > 0) parts.push(`reasons=${reasons.join(",")}`);
  return parts.join("; ").slice(0, 300) || "hours-mcp website extraction";
}

const VALID_CATEGORIES = new Set<StopCategory>(["food", "water", "lodging", "bike"]);

function extractStopMeta(input: SampleInput): StopMeta | null {
  const name = input.name?.trim();
  const category = input.category?.trim();
  const lat = input.lat ?? input.where?.lat;
  const lon = input.lon ?? input.where?.lon;
  const tz = (input.tz ?? input.where?.tz)?.trim();
  if (
    !name ||
    !category ||
    !VALID_CATEGORIES.has(category as StopCategory) ||
    typeof lat !== "number" ||
    !Number.isFinite(lat) ||
    typeof lon !== "number" ||
    !Number.isFinite(lon) ||
    !tz
  ) {
    return null;
  }
  return {
    name: name.slice(0, 200),
    category: category as StopCategory,
    lat,
    lon,
    tz,
  };
}

function normalizeUserId(userId: number | null | undefined): number | null {
  if (userId === undefined || userId === null) return null;
  if (!Number.isInteger(userId) || userId < 1) {
    throw new Error(`userId must be a positive integer or null (got ${userId})`);
  }
  return userId;
}

/**
 * Routes a website-extracted hours suggestion through high-risk checks and
 * deterministic 1-in-N human phone-verification sampling.
 */
export function sampleSuggestion(
  input: SampleInput,
  options: SampleOptions = {},
): SampledSuggestion {
  const sampleEvery = options.sampleEvery ?? 5;
  if (!Number.isInteger(sampleEvery) || sampleEvery < 1) {
    throw new Error(`sampleEvery must be an integer >= 1 (got ${sampleEvery})`);
  }
  const userId = normalizeUserId(options.userId);
  const pendingOnly = options.pendingOnly === true;

  const nowIso = options.now ?? new Date().toISOString();
  const today = input.hoursVerifiedAt ?? nowIso.slice(0, 10);

  let normalizedHours: string | null = input.proposedHours?.trim() || null;
  const reasons: string[] = [];

  if (input.closed === true) {
    reasons.push("closing_stop");
  }

  const existingTrimmed = input.existingHours?.trim() || "";
  if (existingTrimmed && existingTrimmed !== (normalizedHours ?? "")) {
    reasons.push("overwrites_existing_hours");
  }

  if (input.confidence === "low") {
    reasons.push("low_confidence");
  }
  if (input.warnings && input.warnings.length > 0) {
    reasons.push("extraction_warnings");
  }

  if (normalizedHours) {
    const check = checkHours(normalizedHours, input.where);
    if (check.error !== null) {
      reasons.push("invalid_opening_hours");
    } else if (check.normalized) {
      normalizedHours = check.normalized;
    }
  } else if (input.closed !== true) {
    reasons.push("missing_proposed_hours");
  }

  const isHighRisk = reasons.length > 0;
  const seed = `${options.salt ?? ""}\n${input.stopId}\n${normalizedHours ?? ""}\n${input.closed ? "1" : "0"}`;
  const bucket = deterministicBucket(seed, sampleEvery);

  let decision: Decision;
  let riskTier: RiskTier;
  let needsHumanCallCheck = false;
  let requiresModeratorReview = false;

  if (isHighRisk) {
    decision = "pending";
    riskTier = "high";
    requiresModeratorReview = true;
  } else if (bucket === 0) {
    decision = "pending";
    riskTier = "spot_check";
    needsHumanCallCheck = true;
    requiresModeratorReview = true;
    reasons.push(`spot_check_1_in_${sampleEvery}`);
  } else if (pendingOnly) {
    decision = "pending";
    riskTier = "clean";
    requiresModeratorReview = true;
    reasons.push("pending_review_only");
  } else {
    decision = "auto";
    riskTier = "clean";
    reasons.push("clean_auto_batch");
  }

  const fields: SuggestionFields = {};
  if (normalizedHours !== null) {
    fields.hours = normalizedHours;
    fields.hours_source = "community_sheet";
    fields.hours_verified_at = today;
  }
  if (input.notes !== undefined) {
    fields.notes = input.notes?.trim() || null;
  }
  if (input.closed === true) {
    fields.closed = 1;
  }

  const fingerprint = computeSuggestionFingerprint(input.stopId, fields);
  const status = decision === "auto" ? "applied" : "pending";
  const decidedAt = decision === "auto" ? nowIso : null;
  const decidedBy = decision === "auto" ? "hours-mcp:auto" : null;
  const comment = buildComment(input, reasons, needsHumanCallCheck);

  const stopMeta = extractStopMeta(input);

  return {
    stopId: input.stopId,
    decision,
    riskTier,
    needsHumanCallCheck,
    requiresModeratorReview,
    reasons,
    bucket,
    sampleEvery,
    fields,
    fingerprint,
    comment,
    status,
    userId,
    stopMeta,
    website: input.website ?? null,
    phone: input.phone ?? null,
    createdAt: nowIso,
    decidedAt,
    decidedBy,
  };
}

function sqlLiteral(val: string | number | null): string {
  if (val === null) return "NULL";
  if (typeof val === "number") return String(val);
  return `'${val.replace(/'/g, "''")}'`;
}

export function exportBatchSql(items: SampledSuggestion[]): string {
  const lines: string[] = [
    "-- Generated by tools/hours-mcp (D1 stops upsert + suggestions)",
    "-- Note: High-risk, 1-in-N phone-check, and --pending-only items remain status='pending' for /admin/ review.",
  ];

  const emittedStops = new Set<string>();
  for (const item of items) {
    if (item.stopMeta && !emittedStops.has(item.stopId)) {
      emittedStops.add(item.stopId);
      const m = item.stopMeta;
      lines.push(
        `INSERT INTO stops (id, name, category, lat, lon, tz, hours, hours_source, hours_verified_at, notes, closed, updated_at, updated_by) VALUES (${sqlLiteral(item.stopId)}, ${sqlLiteral(m.name)}, ${sqlLiteral(m.category)}, ${sqlLiteral(m.lat)}, ${sqlLiteral(m.lon)}, ${sqlLiteral(m.tz)}, NULL, NULL, NULL, NULL, 0, ${sqlLiteral(item.createdAt)}, 'tile') ON CONFLICT(id) DO NOTHING;`,
      );
    }

    const fieldsJson = JSON.stringify(item.fields);
    lines.push(
      `INSERT INTO suggestions (stop_id, user_id, fields, fingerprint, comment, status, created_at, decided_at, decided_by) VALUES (${sqlLiteral(item.stopId)}, ${sqlLiteral(item.userId)}, ${sqlLiteral(fieldsJson)}, ${sqlLiteral(item.fingerprint)}, ${sqlLiteral(item.comment)}, ${sqlLiteral(item.status)}, ${sqlLiteral(item.createdAt)}, ${sqlLiteral(item.decidedAt)}, ${sqlLiteral(item.decidedBy)});`,
    );

    if (item.decision === "auto" && item.fields.hours) {
      lines.push(
        `UPDATE stops SET hours = ${sqlLiteral(item.fields.hours)}, hours_source = ${sqlLiteral(item.fields.hours_source ?? "community_sheet")}, hours_verified_at = ${sqlLiteral(item.fields.hours_verified_at ?? item.createdAt.slice(0, 10))}, updated_at = ${sqlLiteral(item.createdAt)}, updated_by = 'hours-mcp:auto' WHERE id = ${sqlLiteral(item.stopId)} AND (hours IS NULL OR hours = '') AND closed = 0;`,
      );
    }
  }

  return lines.join("\n") + "\n";
}

export function stageHoursBatch(
  inputs: SampleInput[],
  options: SampleOptions = {},
): StagedBatch {
  const nowIso = options.now ?? new Date().toISOString();
  const sampleEvery = options.sampleEvery ?? 5;
  const items = inputs.map((input) =>
    sampleSuggestion(input, { ...options, now: nowIso }),
  );

  const auto = items.filter((i) => i.decision === "auto");
  const pending = items.filter((i) => i.decision === "pending");
  const summary: BatchSummary = {
    total: items.length,
    autoCount: auto.length,
    pendingCount: pending.length,
    humanCallCheckCount: items.filter((i) => i.needsHumanCallCheck).length,
    highRiskCount: items.filter((i) => i.riskTier === "high").length,
    sampleEvery,
  };

  const jsonPayload: AdminBatchPayload = {
    generatedAt: nowIso,
    sampleEvery,
    summary,
    pending,
    auto,
  };

  return {
    summary,
    items,
    jsonPayload,
    sql: exportBatchSql(items),
  };
}
