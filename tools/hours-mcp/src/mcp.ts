import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { auditHoursBatch } from "./audit.ts";
import { fetchAndExtractHours, type FetchWebsiteOptions } from "./extract-hours.ts";
import type { GeoLocation } from "./opening-hours.ts";
import {
  stageHoursBatch,
  type AdminBatchPayload,
  type SampleInput,
  type StagedBatch,
} from "./sampler.ts";
import { findStopsMissingHours } from "./stops.ts";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26"]);

export const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: "find_stops_missing_hours",
    description:
      "Scan local /server/public/tiles/v2/*.json or a route JSON file for POIs missing opening_hours that have a website or contact:website tag.",
    inputSchema: {
      type: "object",
      properties: {
        tilesDir: {
          type: "string",
          description: "Optional path to tiles/v2 directory (defaults to ../../server/public/tiles/v2).",
        },
        routeJsonPath: {
          type: "string",
          description: "Optional path to a route data JSON file or single tile JSON file.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 1000,
          default: 50,
          description: "Maximum stops to return (default 50).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          default: 0,
          description: "Pagination offset (default 0).",
        },
        includeExistingHours: {
          type: "boolean",
          default: false,
          description: "Include stops that already have opening_hours (default false).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "fetch_website_hours",
    description:
      "Fetch a store's website URL (http/https only; never makes phone calls), extract JSON-LD and text opening hours, and strictly validate/normalize them into OSM opening_hours syntax.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Store website URL (http:// or https://).",
        },
        lat: {
          type: "number",
          description: "Optional POI latitude for opening_hours validation context.",
        },
        lon: {
          type: "number",
          description: "Optional POI longitude for opening_hours validation context.",
        },
        tz: {
          type: "string",
          description: "Optional IANA timezone (e.g. America/Denver) for country/holiday context.",
        },
        timeoutMs: {
          type: "integer",
          minimum: 500,
          maximum: 30000,
          default: 10000,
          description: "HTTP fetch timeout in milliseconds (default 10000).",
        },
        followSubpages: {
          type: "boolean",
          default: false,
          description: "When true and landing page has no valid hours, check up to 3 same-origin /hours|/contact|/location subpages.",
        },
        maxSubpages: {
          type: "integer",
          minimum: 0,
          maximum: 5,
          default: 3,
          description: "Maximum same-origin subpages to check when followSubpages is true (default 3).",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "stage_hours_batch",
    description:
      "Route extracted website hours through high-risk checks and deterministic 1-in-N human phone-verification sampling, producing D1-compatible suggestions SQL and /admin/ review JSON.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          description: "Array of stop hours proposals to evaluate and stage.",
          items: {
            type: "object",
            properties: {
              stopId: { type: "string" },
              name: { type: "string" },
              category: { type: ["string", "null"] },
              lat: { type: "number" },
              lon: { type: "number" },
              tz: { type: "string" },
              proposedHours: { type: ["string", "null"] },
              existingHours: { type: ["string", "null"] },
              closed: { type: "boolean" },
              confidence: { type: "string", enum: ["high", "medium", "low"] },
              warnings: { type: "array", items: { type: "string" } },
              sourceType: { type: "string", enum: ["json-ld", "text"] },
              website: { type: "string" },
              phone: { type: ["string", "null"] },
              hoursVerifiedAt: { type: "string" },
              notes: { type: ["string", "null"] },
              comment: { type: ["string", "null"] },
            },
            required: ["stopId", "proposedHours"],
          },
        },
        sampleEvery: {
          type: "integer",
          minimum: 1,
          default: 5,
          description: "Deterministic 1-in-N sampling rate for human phone verification (default 5).",
        },
        userId: {
          type: ["integer", "null"],
          minimum: 1,
          description: "Optional D1 users.id to attribute suggestions to (defaults to null).",
        },
        pendingOnly: {
          type: "boolean",
          default: false,
          description: "When true, stage every suggestion as status='pending' for /admin/ review.",
        },
        salt: {
          type: "string",
          description: "Optional deterministic salt for batch bucketing.",
        },
        outputDir: {
          type: "string",
          description: "Optional directory to write batch.json and batch.sql files.",
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
  },
  {
    name: "audit_hours_batch",
    description:
      "Audit a staged batch.json for scraping anomalies (happy-hour windows, single-day JSON-LD, AM/PM flips, lodging dining hours) and optionally cross-check against a community GPX waypoint file.",
    inputSchema: {
      type: "object",
      properties: {
        batchJsonPath: {
          type: "string",
          description: "Path to a batch.json file generated by stage_hours_batch or npm run run.",
        },
        gpxPath: {
          type: "string",
          description: "Optional path to a community GPX/XML file with <wpt> hours to cross-check against.",
        },
        outAuditPath: {
          type: "string",
          description: "Optional path to write the JSON audit report.",
        },
        outCleanSqlPath: {
          type: "string",
          description: "Optional path to write cleaned D1 SQL excluding anomalous items.",
        },
      },
      required: ["batchJsonPath"],
      additionalProperties: false,
    },
  },
];

function makeError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function makeResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function parseGeo(args: Record<string, unknown>): GeoLocation | undefined {
  if (
    typeof args.lat === "number" &&
    typeof args.lon === "number" &&
    typeof args.tz === "string"
  ) {
    return { lat: args.lat, lon: args.lon, tz: args.tz };
  }
  return undefined;
}

export async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError: boolean }> {
  try {
    if (name === "find_stops_missing_hours") {
      const result = findStopsMissingHours({
        tilesDir: typeof args.tilesDir === "string" ? args.tilesDir : undefined,
        routeJsonPath:
          typeof args.routeJsonPath === "string" ? args.routeJsonPath : undefined,
        limit: typeof args.limit === "number" ? args.limit : undefined,
        offset: typeof args.offset === "number" ? args.offset : undefined,
        includeExistingHours:
          typeof args.includeExistingHours === "boolean"
            ? args.includeExistingHours
            : undefined,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: false,
      };
    }

    if (name === "fetch_website_hours") {
      if (typeof args.url !== "string" || !args.url.trim()) {
        throw new Error("Missing required argument: url");
      }
      const result = await fetchAndExtractHours(args.url, parseGeo(args), {
        timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
        followSubpages:
          typeof args.followSubpages === "boolean" ? args.followSubpages : undefined,
        maxSubpages:
          typeof args.maxSubpages === "number" ? args.maxSubpages : undefined,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: false,
      };
    }

    if (name === "stage_hours_batch") {
      if (!Array.isArray(args.items)) {
        throw new Error("Missing required argument: items (array)");
      }
      const batch = stageHoursBatch(args.items as SampleInput[], {
        sampleEvery:
          typeof args.sampleEvery === "number" ? args.sampleEvery : undefined,
        userId:
          typeof args.userId === "number" || args.userId === null
            ? args.userId
            : undefined,
        pendingOnly:
          typeof args.pendingOnly === "boolean" ? args.pendingOnly : undefined,
        salt: typeof args.salt === "string" ? args.salt : undefined,
      });

      let writtenFiles: { json: string; sql: string } | undefined;
      if (typeof args.outputDir === "string" && args.outputDir.trim()) {
        const dir = resolve(args.outputDir);
        mkdirSync(dir, { recursive: true });
        const jsonPath = join(dir, "batch.json");
        const sqlPath = join(dir, "batch.sql");
        writeFileSync(jsonPath, JSON.stringify(batch.jsonPayload, null, 2) + "\n", "utf8");
        writeFileSync(sqlPath, batch.sql, "utf8");
        writtenFiles = { json: jsonPath, sql: sqlPath };
      }

      const payload = writtenFiles ? { ...batch, writtenFiles } : batch;
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        isError: false,
      };
    }

    if (name === "audit_hours_batch") {
      if (typeof args.batchJsonPath !== "string" || !args.batchJsonPath.trim()) {
        throw new Error("Missing required argument: batchJsonPath");
      }
      const batchPayload = JSON.parse(
        readFileSync(resolve(args.batchJsonPath), "utf8"),
      ) as AdminBatchPayload;
      const report = auditHoursBatch(batchPayload, {
        gpxPath: typeof args.gpxPath === "string" && args.gpxPath.trim() ? resolve(args.gpxPath) : undefined,
      });
      const writtenFiles: { audit?: string; cleanSql?: string } = {};
      if (typeof args.outAuditPath === "string" && args.outAuditPath.trim()) {
        const p = resolve(args.outAuditPath);
        writeFileSync(p, JSON.stringify({ ...report, cleanSql: undefined }, null, 2) + "\n", "utf8");
        writtenFiles.audit = p;
      }
      if (typeof args.outCleanSqlPath === "string" && args.outCleanSqlPath.trim()) {
        const p = resolve(args.outCleanSqlPath);
        writeFileSync(p, report.cleanSql, "utf8");
        writtenFiles.cleanSql = p;
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                summary: report.summary,
                needsReview: report.needsReview.map((n) => ({
                  stopId: n.stopId,
                  name: n.name,
                  category: n.category,
                  proposedHours: n.proposedHours,
                  website: n.website,
                  phone: n.phone,
                  needsHumanCallCheck: n.needsHumanCallCheck,
                  anomalies: n.anomalies,
                  gpxMatch: n.gpxMatch,
                })),
                verifiedCount: report.verified.length,
                writtenFiles,
              },
              null,
              2,
            ),
          },
        ],
        isError: false,
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      content: [{ type: "text", text: message }],
      isError: true,
    };
  }
}

export async function handleJsonRpcMessage(
  raw: unknown,
): Promise<JsonRpcResponse | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return makeError(null, -32600, "Invalid Request");
  }
  const req = raw as Partial<JsonRpcRequest>;
  const hasId = Object.prototype.hasOwnProperty.call(req, "id") && req.id !== undefined;
  const id = hasId ? (req.id ?? null) : null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return makeError(id, -32600, "Invalid Request");
  }

  // Notifications carry no id and receive no response.
  if (!hasId || req.method === "notifications/initialized" || req.method.startsWith("notifications/")) {
    return null;
  }

  const params =
    req.params && typeof req.params === "object" && !Array.isArray(req.params)
      ? req.params
      : {};

  switch (req.method) {
    case "initialize": {
      const requestedVersion =
        typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
        ? requestedVersion
        : "2024-11-05";
      return makeResult(id, {
        protocolVersion,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: "pie-town-hours-mcp",
          version: "0.1.0",
        },
      });
    }

    case "ping":
      return makeResult(id, {});

    case "tools/list":
      return makeResult(id, { tools: TOOL_DEFINITIONS });

    case "tools/call": {
      const toolName = params.name;
      if (typeof toolName !== "string" || !toolName) {
        return makeError(id, -32602, "Invalid params: missing tool name");
      }
      if (!TOOL_DEFINITIONS.some((t) => t.name === toolName)) {
        return makeError(id, -32602, `Unknown tool: ${toolName}`);
      }
      const toolArgs =
        params.arguments &&
        typeof params.arguments === "object" &&
        !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const result = await callTool(toolName, toolArgs);
      return makeResult(id, result);
    }

    default:
      return makeError(id, -32601, `Method not found: ${req.method}`);
  }
}

export function runStdioServer(): void {
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    void (async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        const errRes = makeError(null, -32700, "Parse error");
        process.stdout.write(JSON.stringify(errRes) + "\n");
        return;
      }
      const res = await handleJsonRpcMessage(parsed);
      if (res !== null) {
        process.stdout.write(JSON.stringify(res) + "\n");
      }
    })();
  });
}

export interface BatchRunOptions {
  tilesDir?: string;
  routeJsonPath?: string;
  limit?: number;
  offset?: number;
  includeExistingHours?: boolean;
  sampleEvery?: number;
  userId?: number | null;
  pendingOnly?: boolean;
  salt?: string;
  concurrency?: number;
  timeoutMs?: number;
  followSubpages?: boolean;
  outputDir?: string;
  now?: string;
  fetcher?: FetchWebsiteOptions["fetcher"];
  onProgress?: (done: number, total: number, stopId: string) => void;
}

export interface BatchRunResult {
  scanned: number;
  totalMatched: number;
  offset: number;
  limit: number;
  extractedCount: number;
  noHoursCount: number;
  errorCount: number;
  errors: Array<{ stopId: string; name: string; website: string; error: string }>;
  batch: StagedBatch;
  writtenFiles?: { json: string; sql: string; report: string };
}

export async function runBatchEnrichment(
  options: BatchRunOptions = {},
): Promise<BatchRunResult> {
  const scan = findStopsMissingHours({
    tilesDir: options.tilesDir,
    routeJsonPath: options.routeJsonPath,
    limit: options.limit ?? 50,
    offset: options.offset ?? 0,
    includeExistingHours: options.includeExistingHours,
  });

  const concurrency = Math.max(1, Math.min(20, Math.trunc(options.concurrency ?? 6)));
  const extracted: SampleInput[] = [];
  const errors: Array<{ stopId: string; name: string; website: string; error: string }> = [];
  let noHoursCount = 0;
  let nextIdx = 0;
  let doneCount = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIdx++;
      if (idx >= scan.stops.length) return;
      const stop = scan.stops[idx];
      try {
        const res = await fetchAndExtractHours(
          stop.website,
          { lat: stop.lat, lon: stop.lon, tz: stop.tz },
          {
            timeoutMs: options.timeoutMs,
            fetcher: options.fetcher,
            followSubpages: options.followSubpages ?? true,
          },
        );
        if (res.best) {
          extracted.push({
            stopId: stop.stopId,
            name: stop.name,
            category: stop.category,
            lat: stop.lat,
            lon: stop.lon,
            tz: stop.tz,
            proposedHours: res.best.hours,
            existingHours: stop.existingHours,
            confidence: res.best.confidence,
            warnings: res.best.warnings,
            sourceType: res.best.sourceType,
            website: res.finalUrl || stop.website,
            phone: stop.phone,
            where: { lat: stop.lat, lon: stop.lon, tz: stop.tz },
          });
        } else {
          noHoursCount++;
        }
      } catch (err) {
        errors.push({
          stopId: stop.stopId,
          name: stop.name,
          website: stop.website,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        doneCount++;
        options.onProgress?.(doneCount, scan.stops.length, stop.stopId);
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, scan.stops.length)) },
    () => worker(),
  );
  await Promise.all(workers);

  extracted.sort((a, b) => a.stopId.localeCompare(b.stopId));
  errors.sort((a, b) => a.stopId.localeCompare(b.stopId));

  const batch = stageHoursBatch(extracted, {
    sampleEvery: options.sampleEvery,
    userId: options.userId,
    pendingOnly: options.pendingOnly,
    salt: options.salt,
    now: options.now,
  });

  let writtenFiles: { json: string; sql: string; report: string } | undefined;
  if (options.outputDir && options.outputDir.trim()) {
    const dir = resolve(options.outputDir);
    mkdirSync(dir, { recursive: true });
    const jsonPath = join(dir, "batch.json");
    const sqlPath = join(dir, "batch.sql");
    const reportPath = join(dir, "run-report.json");
    writeFileSync(jsonPath, JSON.stringify(batch.jsonPayload, null, 2) + "\n", "utf8");
    writeFileSync(sqlPath, batch.sql, "utf8");
    writeFileSync(
      reportPath,
      JSON.stringify(
        {
          scanned: scan.returned,
          totalMatched: scan.totalMatched,
          offset: scan.offset,
          limit: scan.limit,
          extractedCount: extracted.length,
          noHoursCount,
          errorCount: errors.length,
          summary: batch.summary,
          errors,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
    writtenFiles = { json: jsonPath, sql: sqlPath, report: reportPath };
  }

  return {
    scanned: scan.returned,
    totalMatched: scan.totalMatched,
    offset: scan.offset,
    limit: scan.limit,
    extractedCount: extracted.length,
    noHoursCount,
    errorCount: errors.length,
    errors,
    batch,
    writtenFiles,
  };
}

const CLI_USAGE = `pie-town-hours-mcp — Website-based POI opening_hours enrichment & 1-in-N spot-check sampler

Usage:
  node --experimental-strip-types --no-warnings src/mcp.ts
      Run as stdio JSON-RPC 2.0 MCP server (default when invoked with no arguments).

  node --experimental-strip-types --no-warnings src/mcp.ts run [--tiles <dir>] [--route <file>] [--limit N] [--offset N] [--sample-every N] [--user-id N] [--pending-only] [--no-subpages] [--concurrency N] [--timeout-ms N] [--out-dir <dir>]
      Scan stops missing hours, fetch websites concurrently (with /hours & /contact subpage fallback), and stage batch.json + batch.sql.

  node --experimental-strip-types --no-warnings src/mcp.ts audit <batch.json> [--gpx <file>] [--out-audit <file>] [--out-clean-sql <file>]
      Audit a staged batch.json for scraping anomalies and optionally cross-check against a community GPX file.

  node --experimental-strip-types --no-warnings src/mcp.ts scan [--tiles <dir>] [--route <file>] [--limit N] [--offset N]
      Find stops missing hours that have a website/contact:website tag.

  node --experimental-strip-types --no-warnings src/mcp.ts fetch <url> [--tz <zone>] [--lat N] [--lon N]
      Fetch a website URL and extract/validate OSM opening_hours (JSON-LD + text).

  node --experimental-strip-types --no-warnings src/mcp.ts stage <items.json> [--sample-every N] [--user-id N] [--pending-only] [--out-sql <file>] [--out-json <file>]
      Run 1-in-N human phone-verification sampling and export D1 SQL / admin JSON.
`;

function flagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

async function runCli(args: string[]): Promise<void> {
  const cmd = args[0];
  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    process.stdout.write(CLI_USAGE);
    return;
  }

  if (cmd === "run") {
    const tilesDir = flagValue(args, "--tiles");
    const routeJsonPath = flagValue(args, "--route");
    const limitRaw = flagValue(args, "--limit");
    const offsetRaw = flagValue(args, "--offset");
    const sampleEveryRaw = flagValue(args, "--sample-every");
    const userIdRaw = flagValue(args, "--user-id");
    const concurrencyRaw = flagValue(args, "--concurrency");
    const timeoutMsRaw = flagValue(args, "--timeout-ms");
    const salt = flagValue(args, "--salt");
    const pendingOnly = hasFlag(args, "--pending-only");
    const followSubpages = !hasFlag(args, "--no-subpages");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const outputDir = flagValue(args, "--out-dir") ?? join("out", `run-${stamp}`);

    const result = await runBatchEnrichment({
      tilesDir,
      routeJsonPath,
      limit: limitRaw ? Number(limitRaw) : 50,
      offset: offsetRaw ? Number(offsetRaw) : 0,
      sampleEvery: sampleEveryRaw ? Number(sampleEveryRaw) : 5,
      userId: userIdRaw ? Number(userIdRaw) : undefined,
      pendingOnly,
      followSubpages,
      salt,
      concurrency: concurrencyRaw ? Number(concurrencyRaw) : 6,
      timeoutMs: timeoutMsRaw ? Number(timeoutMsRaw) : 10_000,
      outputDir,
      onProgress: (done, total, stopId) => {
        if (done === total || done % 10 === 0) {
          process.stderr.write(`[${done}/${total}] fetched ${stopId}\n`);
        }
      },
    });

    process.stdout.write(
      JSON.stringify(
        {
          scanned: result.scanned,
          totalMatched: result.totalMatched,
          offset: result.offset,
          limit: result.limit,
          extractedCount: result.extractedCount,
          noHoursCount: result.noHoursCount,
          errorCount: result.errorCount,
          summary: result.batch.summary,
          writtenFiles: result.writtenFiles,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  if (cmd === "scan") {
    const tilesDir = flagValue(args, "--tiles");
    const routeJsonPath = flagValue(args, "--route");
    const limitRaw = flagValue(args, "--limit");
    const offsetRaw = flagValue(args, "--offset");
    const result = findStopsMissingHours({
      tilesDir,
      routeJsonPath,
      limit: limitRaw ? Number(limitRaw) : undefined,
      offset: offsetRaw ? Number(offsetRaw) : undefined,
    });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }

  if (cmd === "fetch") {
    const url = args[1];
    if (!url || url.startsWith("-")) {
      throw new Error("Usage: fetch <url> [--tz <zone>] [--lat N] [--lon N]");
    }
    const tz = flagValue(args, "--tz");
    const lat = flagValue(args, "--lat");
    const lon = flagValue(args, "--lon");
    const where =
      tz && lat && lon
        ? { tz, lat: Number(lat), lon: Number(lon) }
        : undefined;
    const result = await fetchAndExtractHours(url, where);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }

  if (cmd === "stage") {
    const inputPath = args[1];
    if (!inputPath || inputPath.startsWith("-")) {
      throw new Error(
        "Usage: stage <items.json> [--sample-every N] [--out-sql <file>] [--out-json <file>]",
      );
    }
    const raw = JSON.parse(readFileSync(resolve(inputPath), "utf8")) as unknown;
    const items = Array.isArray(raw)
      ? (raw as SampleInput[])
      : ((raw as { items?: SampleInput[] }).items ?? []);
    const sampleEveryRaw = flagValue(args, "--sample-every");
    const userIdRaw = flagValue(args, "--user-id");
    const pendingOnly = hasFlag(args, "--pending-only");
    const batch = stageHoursBatch(items, {
      sampleEvery: sampleEveryRaw ? Number(sampleEveryRaw) : undefined,
      userId: userIdRaw ? Number(userIdRaw) : undefined,
      pendingOnly,
    });

    const outSql = flagValue(args, "--out-sql");
    const outJson = flagValue(args, "--out-json");
    if (outSql) writeFileSync(resolve(outSql), batch.sql, "utf8");
    if (outJson) {
      writeFileSync(
        resolve(outJson),
        JSON.stringify(batch.jsonPayload, null, 2) + "\n",
        "utf8",
      );
    }
    process.stdout.write(JSON.stringify(batch.summary, null, 2) + "\n");
    return;
  }

  if (cmd === "audit") {
    const batchPath = args[1];
    if (!batchPath || batchPath.startsWith("-")) {
      throw new Error(
        "Usage: audit <batch.json> [--gpx <file>] [--out-audit <file>] [--out-clean-sql <file>]",
      );
    }
    const batchPayload = JSON.parse(readFileSync(resolve(batchPath), "utf8")) as AdminBatchPayload;
    const gpxPath = flagValue(args, "--gpx");
    const report = auditHoursBatch(batchPayload, {
      gpxPath: gpxPath ? resolve(gpxPath) : undefined,
    });
    const outAudit = flagValue(args, "--out-audit");
    const outCleanSql = flagValue(args, "--out-clean-sql");
    if (outAudit) {
      writeFileSync(
        resolve(outAudit),
        JSON.stringify({ ...report, cleanSql: undefined }, null, 2) + "\n",
        "utf8",
      );
    }
    if (outCleanSql) {
      writeFileSync(resolve(outCleanSql), report.cleanSql, "utf8");
    }
    process.stdout.write(
      JSON.stringify(
        {
          summary: report.summary,
          needsReview: report.needsReview.map((n) => ({
            stopId: n.stopId,
            name: n.name,
            proposedHours: n.proposedHours,
            needsHumanCallCheck: n.needsHumanCallCheck,
            anomalies: n.anomalies.map((a) => a.code),
            gpxMatch: n.gpxMatch
              ? { wptName: n.gpxMatch.wptName, gpxHours: n.gpxMatch.gpxHours, status: n.gpxMatch.status }
              : null,
          })),
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  throw new Error(`Unknown CLI command: ${cmd}\n\n${CLI_USAGE}`);
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    runStdioServer();
  } else {
    runCli(args).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(msg + "\n");
      process.exitCode = 1;
    });
  }
}
