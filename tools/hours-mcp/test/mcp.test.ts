import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { handleJsonRpcMessage, runBatchEnrichment } from "../src/mcp.ts";
import { findStopsMissingHours } from "../src/stops.ts";

describe("findStopsMissingHours", () => {
  it("scans tile JSON files for stops missing hours with website/contact:website", () => {
    const dir = mkdtempSync(join(tmpdir(), "hours-mcp-tiles-"));
    try {
      writeFileSync(join(dir, "index.json"), JSON.stringify({ format: 2 }), "utf8");
      writeFileSync(
        join(dir, "127_-427.json"),
        JSON.stringify([
          ["n", 1, 31.8, -106.5, { name: "Needs Hours", shop: "supermarket", website: "https://needshours.example", phone: "+1 555-0001" }, 4, "America/Denver"],
          ["w", 2, 31.81, -106.51, { name: "Has Hours", amenity: "restaurant", opening_hours: "Mo-Su 08:00-20:00", website: "https://hashours.example" }, 4, "America/Denver"],
          ["n", 3, 31.82, -106.52, { name: "Contact Website", amenity: "cafe", "contact:website": "cafe.example" }, 3, "America/Denver"],
          ["n", 4, 31.83, -106.53, { name: "No Website", shop: "convenience" }, 2, "America/Denver"],
        ]),
        "utf8",
      );

      const res = findStopsMissingHours({ tilesDir: dir });
      assert.equal(res.totalMatched, 2);
      assert.deepEqual(
        res.stops.map((s) => s.stopId),
        ["osm:node/1", "osm:node/3"],
      );
      assert.equal(res.stops[0].website, "https://needshours.example/");
      assert.equal(res.stops[0].phone, "+1 555-0001");
      assert.equal(res.stops[1].website, "https://cafe.example/");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("scans a RouteData JSON file and deduplicates multi-pass stops", () => {
    const dir = mkdtempSync(join(tmpdir(), "hours-mcp-route-"));
    try {
      const routePath = join(dir, "route.json");
      writeFileSync(
        routePath,
        JSON.stringify({
          routeId: "test-route",
          pois: [
            { id: "osm:node/10#food", name: "Cafe", category: "food", lat: 35.0, lon: -108.0, tz: "America/Denver", hours: null, website: "https://cafe10.example" },
            { id: "osm:node/10#food#p2", name: "Cafe", category: "food", lat: 35.0, lon: -108.0, tz: "America/Denver", hours: null, website: "https://cafe10.example" },
            { id: "osm:node/11", name: "Market", category: "food", lat: 35.1, lon: -108.1, tz: "America/Denver", hours: "24/7", website: "https://market11.example" },
          ],
        }),
        "utf8",
      );

      const res = findStopsMissingHours({ routeJsonPath: routePath });
      assert.equal(res.totalMatched, 1);
      assert.equal(res.stops[0].stopId, "osm:node/10#food");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MCP JSON-RPC 2.0 handler", () => {
  it("handles initialize, notifications/initialized, tools/list, and tools/call", async () => {
    const initRes = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", clientInfo: { name: "test", version: "1.0" } },
    });
    assert.ok(initRes && "result" in initRes);
    const initPayload = initRes.result as { protocolVersion: string; serverInfo: { name: string } };
    assert.equal(initPayload.protocolVersion, "2024-11-05");
    assert.equal(initPayload.serverInfo.name, "pie-town-hours-mcp");

    const notifRes = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    assert.equal(notifRes, null);

    const listRes = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    assert.ok(listRes && "result" in listRes);
    const tools = (listRes.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      ["find_stops_missing_hours", "fetch_website_hours", "stage_hours_batch", "audit_hours_batch"],
    );

    const stageRes = await handleJsonRpcMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "stage_hours_batch",
        arguments: {
          sampleEvery: 5,
          items: [
            {
              stopId: "osm:node/555",
              proposedHours: "Mo-Fr 09:00-17:00",
              confidence: "high",
              sourceType: "json-ld",
              website: "https://example.com",
            },
          ],
        },
      },
    });
    assert.ok(stageRes && "result" in stageRes);
    const callPayload = stageRes.result as { isError: boolean; content: Array<{ text: string }> };
    assert.equal(callPayload.isError, false);
    const parsedBatch = JSON.parse(callPayload.content[0].text) as { summary: { total: number } };
    assert.equal(parsedBatch.summary.total, 1);
  });

  it("fetches and extracts hours via fetch_website_hours tool against a local HTTP server", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`
        <!doctype html>
        <html>
          <head>
            <script type="application/ld+json">
              {"@type":"Store","openingHours":["Mo-Sa 08:00-20:00","Su 09:00-18:00"]}
            </script>
          </head>
          <body>Welcome!</body>
        </html>
      `);
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      const url = `http://127.0.0.1:${addr.port}/`;
      const callRes = await handleJsonRpcMessage({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "fetch_website_hours",
          arguments: { url, lat: 39.74, lon: -104.99, tz: "America/Denver" },
        },
      });
      assert.ok(callRes && "result" in callRes);
      const payload = callRes.result as { isError: boolean; content: Array<{ text: string }> };
      assert.equal(payload.isError, false);
      const body = JSON.parse(payload.content[0].text) as { best: { hours: string; sourceType: string } | null };
      assert.ok(body.best);
      assert.equal(body.best.sourceType, "json-ld");
      assert.equal(body.best.hours, "Mo-Sa 08:00-20:00; Su 09:00-18:00");
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});

describe("MCP stdio transport end-to-end", () => {
  it("responds to JSON-RPC requests over stdin/stdout", async () => {
    const mcpPath = resolve(fileURLToPath(import.meta.url), "../../src/mcp.ts");
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", mcpPath],
      { stdio: ["pipe", "pipe", "pipe"] },
    );

    const lines: string[] = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) lines.push(line);
      }
    });

    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolveExit) => {
      child.on("close", (code) => resolveExit(code));
    });

    assert.equal(exitCode, 0);
    assert.equal(lines.length, 2);
    const r1 = JSON.parse(lines[0]) as { id: number; result: { serverInfo: { name: string } } };
    const r2 = JSON.parse(lines[1]) as { id: number; result: { tools: Array<{ name: string }> } };
    assert.equal(r1.id, 1);
    assert.equal(r1.result.serverInfo.name, "pie-town-hours-mcp");
    assert.equal(r2.id, 2);
    assert.equal(r2.result.tools.length, 4);
  });
});

describe("runBatchEnrichment local runner", () => {
  it("scans, fetches, stages with stops upsert + userId, and writes batch files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hours-mcp-run-"));
    const tilesDir = join(dir, "tiles");
    const outDir = join(dir, "out");
    try {
      const { mkdirSync } = await import("node:fs");
      mkdirSync(tilesDir, { recursive: true });
      writeFileSync(
        join(tilesDir, "154_-424.json"),
        JSON.stringify([
          ["n", 101, 38.53, -105.99, { name: "Trail Cafe", amenity: "cafe", website: "https://trailcafe.example" }, 3, "America/Denver"],
          ["n", 102, 38.54, -105.98, { name: "No Hours Yet", shop: "convenience", website: "https://nohours.example" }, 3, "America/Denver"],
        ]),
        "utf8",
      );

      const res = await runBatchEnrichment({
        tilesDir,
        outputDir: outDir,
        limit: 10,
        sampleEvery: 5,
        userId: 2,
        pendingOnly: true,
        now: "2026-12-10T12:00:00Z",
        fetcher: async (input) => {
          const url = String(input);
          if (url.includes("trailcafe.example")) {
            return new Response(
              `<script type="application/ld+json">{"@type":"Cafe","openingHours":"Mo-Su 07:00-19:00"}</script>`,
              { status: 200, headers: { "content-type": "text/html" } },
            );
          }
          return new Response("<html><body>Coming soon</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        },
      });

      assert.equal(res.scanned, 2);
      assert.equal(res.extractedCount, 1);
      assert.equal(res.noHoursCount, 1);
      assert.equal(res.errorCount, 0);
      assert.equal(res.batch.summary.pendingCount, 1);
      assert.ok(res.writtenFiles);
      assert.equal(existsSync(res.writtenFiles.sql), true);
      assert.equal(existsSync(res.writtenFiles.json), true);
      assert.equal(existsSync(res.writtenFiles.report), true);
      const sql = readFileSync(res.writtenFiles.sql, "utf8");
      assert.match(sql, /INSERT INTO stops .* ON CONFLICT\(id\) DO NOTHING;/);
      assert.match(sql, /INSERT INTO suggestions .* VALUES \('osm:node\/101', 2,/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
