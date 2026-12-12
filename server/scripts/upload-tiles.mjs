// Incremental R2 tile uploader for Pie Town stop-map tiles.
// Uploads files from server/.tiles/v2/ to R2 bucket `pie-town-tiles` under key prefix `v2/`.
// Tracks uploaded SHA-256 hashes in <dir>/.r2-uploaded.json (never uploaded to R2) so repeat runs
// only upload new or changed files. Uploads square/part/hours data files first, and uploads
// index.json, squares.txt, and regions.json LAST so clients never observe a broken index.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const DEFAULT_BUCKET = "pie-town-tiles";
export const KEY_PREFIX = "v2/";
export const CACHE_CONTROL = "public, max-age=3600";
export const MANIFEST_FILENAME = ".r2-uploaded.json";
export const LOCAL_MANIFEST_FILENAME = ".r2-uploaded-local.json";
export const DEFAULT_CONCURRENCY = 4;
export const DEFAULT_MAX_RETRIES = 6;
export const DEFAULT_RETRY_DELAY_MS = 1000;
const CHECKPOINT_EVERY = 25;

export const METADATA_FILES = ["index.json", "squares.txt", "regions.json"];
const METADATA_ORDER = new Map(METADATA_FILES.map((name, i) => [name, i]));

export const TILE_PATH_RE =
  /^(index\.json|squares\.txt|regions\.json|-?\d{1,4}_-?\d{1,4}\.json|parts\/-?\d{1,4}_-?\d{1,4}\.\d+\.json|hours\/-?\d{1,4}_-?\d{1,4}\.json)$/;

const SERVER_DIR = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PRIMARY_TILES_DIR = resolve(SERVER_DIR, ".tiles", "v2");
const LEGACY_TILES_DIR = resolve(SERVER_DIR, "public", "tiles", "v2");
const DEFAULT_TILES_DIR = existsSync(PRIMARY_TILES_DIR) || !existsSync(LEGACY_TILES_DIR)
  ? PRIMARY_TILES_DIR
  : LEGACY_TILES_DIR;
const LOCAL_WRANGLER_BIN = resolve(SERVER_DIR, "node_modules", "wrangler", "bin", "wrangler.js");

const USAGE = `Usage: node scripts/upload-tiles.mjs [options]

  --bucket <name>     R2 bucket name (default: ${DEFAULT_BUCKET})
  --dir <path>        Local tiles directory (default: server/.tiles/v2)
  --dry-run           Show what would be uploaded without writing to R2 or manifest
  --all               Force re-upload of all tile files, ignoring manifest
  --concurrency <n>   Parallel wrangler uploads (default: ${DEFAULT_CONCURRENCY})
  --local             Omit --remote for local wrangler testing
  -h, --help          Show this help
`;

/** Returns true if a relative forward-slash path is a valid tile object to upload. */
export function isValidTilePath(relPath) {
  return typeof relPath === "string" && TILE_PATH_RE.test(relPath);
}

/** Maps a validated relative tile path (e.g. "parts/162_-421.1.json") to its R2 key ("v2/..."). */
export function toR2Key(relPath, prefix = KEY_PREFIX) {
  const normalized = relPath.replace(/\\/g, "/");
  if (!isValidTilePath(normalized)) {
    throw new Error(`Invalid tile path: ${relPath}`);
  }
  return `${prefix}${normalized}`;
}

/** Returns the HTTP Content-Type header for a tile path. */
export function contentTypeFor(relPath) {
  if (relPath.endsWith(".json")) return "application/json; charset=utf-8";
  if (relPath.endsWith(".txt")) return "text/plain; charset=utf-8";
  throw new Error(`Unsupported tile file extension: ${relPath}`);
}

/** Computes lowercase hex SHA-256 of a Buffer or string. */
export function sha256Buffer(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** Computes lowercase hex SHA-256 of a file on disk. */
export function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

/**
 * Walks a local tiles directory and collects all valid tile files:
 * index.json, squares.txt, regions.json, <cell>.json, parts/<cell>.<n>.json, hours/<cell>.json.
 * Never collects .r2-uploaded.json or unknown files/directories.
 */
export function collectTileFiles(tilesDir) {
  const root = resolve(tilesDir);
  if (!existsSync(root)) return [];
  const results = [];

  function scan(subDir) {
    const absDir = subDir ? join(root, subDir) : root;
    if (!existsSync(absDir)) return;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        if (!subDir && (entry.name === "parts" || entry.name === "hours")) {
          scan(entry.name);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const relPath = subDir ? `${subDir}/${entry.name}` : entry.name;
      if (!isValidTilePath(relPath)) continue;
      const fullPath = join(absDir, entry.name);
      results.push({ relPath, fullPath, size: statSync(fullPath).size });
    }
  }

  scan("");
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

/**
 * Compares hashed local entries against previously uploaded hashes.
 * Each entry must have `{ relPath, sha256 }`.
 */
export function diffManifest(entries, previousHashes = {}, { all = false } = {}) {
  const toUpload = [];
  const skipped = [];
  for (const entry of entries) {
    if (all || previousHashes[entry.relPath] !== entry.sha256) {
      toUpload.push(entry);
    } else {
      skipped.push(entry);
    }
  }
  return { toUpload, skipped };
}

/**
 * Partitions entries into Phase 1 (`dataFiles`: cells, parts, hours) and Phase 2 (`metaFiles`:
 * index.json, squares.txt, regions.json) so metadata manifests are always uploaded LAST.
 */
export function partitionUploads(entries) {
  const dataFiles = [];
  const metaFiles = [];
  for (const entry of entries) {
    if (METADATA_ORDER.has(entry.relPath)) {
      metaFiles.push(entry);
    } else {
      dataFiles.push(entry);
    }
  }
  dataFiles.sort((a, b) => a.relPath.localeCompare(b.relPath));
  metaFiles.sort((a, b) => METADATA_ORDER.get(a.relPath) - METADATA_ORDER.get(b.relPath));
  return { dataFiles, metaFiles };
}

/** Returns entries in strict upload order: all data files first, metadata files last. */
export function orderUploads(entries) {
  const { dataFiles, metaFiles } = partitionUploads(entries);
  return [...dataFiles, ...metaFiles];
}

/** Builds the `npx` argument list for `wrangler r2 object put`. */
export function buildWranglerArgs({
  bucket = DEFAULT_BUCKET,
  key,
  filePath,
  contentType,
  cacheControl = CACHE_CONTROL,
  local = false,
}) {
  return [
    "wrangler",
    "r2",
    "object",
    "put",
    `${bucket}/${key}`,
    "--file",
    filePath,
    ...(local ? [] : ["--remote"]),
    "--content-type",
    contentType,
    "--cache-control",
    cacheControl,
  ];
}

export function loadManifest(manifestPath, bucket) {
  if (!existsSync(manifestPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (parsed && typeof parsed === "object") {
      if (parsed.bucket && parsed.bucket !== bucket) return {};
      if (parsed.files && typeof parsed.files === "object") return { ...parsed.files };
    }
  } catch {
    // Ignore corrupt manifest and treat as empty.
  }
  return {};
}

export function saveManifest(manifestPath, bucket, hashes) {
  const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(
    manifestPath,
    `${JSON.stringify({ bucket, prefix: KEY_PREFIX, updatedAt: new Date().toISOString(), files: sorted }, null, 2)}\n`,
  );
}

function quoteWinArg(arg) {
  return /[\s;&|<>^()"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function encodeR2Key(key) {
  return key.split("/").map(encodeURIComponent).join("/");
}

/** Reads Wrangler's existing OAuth token (or CLOUDFLARE_API_TOKEN) without logging it. */
function readCloudflareToken() {
  if (process.env.CLOUDFLARE_API_TOKEN?.trim()) {
    return process.env.CLOUDFLARE_API_TOKEN.trim();
  }
  const candidates = [];
  if (process.env.XDG_CONFIG_HOME) {
    candidates.push(join(process.env.XDG_CONFIG_HOME, ".wrangler", "config", "default.toml"));
  }
  if (process.env.APPDATA) {
    candidates.push(join(process.env.APPDATA, "xdg.config", ".wrangler", "config", "default.toml"));
  }
  if (process.env.HOME) {
    candidates.push(join(process.env.HOME, ".config", ".wrangler", "config", "default.toml"));
    candidates.push(join(process.env.HOME, "Library", "Preferences", ".wrangler", "config", "default.toml"));
  }
  for (const cfgPath of candidates) {
    if (!existsSync(cfgPath)) continue;
    try {
      const text = readFileSync(cfgPath, "utf8");
      const m = /^\s*oauth_token\s*=\s*"([^"]+)"/m.exec(text);
      if (m?.[1]) return m[1];
    } catch {
      // Ignore unreadable config; caller falls back to wrangler CLI.
    }
  }
  return null;
}

/** Builds a fast persistent-process R2 HTTP uploader using existing Cloudflare auth, or null to use wrangler CLI. */
async function createDirectR2Uploader(bucket) {
  const token = readCloudflareToken();
  if (!token) return null;

  let accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || "";
  if (!accountId) {
    try {
      const res = await fetch("https://api.cloudflare.com/client/v4/accounts?per_page=5", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      const body = await res.json();
      const accounts = Array.isArray(body?.result) ? body.result : [];
      if (accounts.length !== 1 || typeof accounts[0]?.id !== "string") return null;
      accountId = accounts[0].id;
    } catch {
      return null;
    }
  }

  return async function putDirect(_args, item) {
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/${encodeURIComponent(bucket)}/objects/${encodeR2Key(item.key)}`;
    const body = readFileSync(item.fullPath);
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": item.contentType,
        "Cache-Control": CACHE_CONTROL,
      },
      body,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      const err = new Error(`R2 API HTTP ${res.status}: ${detail.slice(0, 200).trim()}`);
      err.status = res.status;
      const retryAfter = res.headers.get("retry-after");
      if (retryAfter) {
        const secs = Number(retryAfter);
        if (Number.isFinite(secs) && secs > 0) err.retryAfterMs = secs * 1000;
      }
      throw err;
    }
  };
}

export async function withRetries(
  fn,
  { maxRetries = DEFAULT_MAX_RETRIES, baseDelayMs = DEFAULT_RETRY_DELAY_MS, onRateLimit } = {},
) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      attempt++;
      const status = typeof err?.status === "number" ? err.status : null;
      const nonRetryable = status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (nonRetryable || attempt > maxRetries) throw err;
      if (baseDelayMs > 0) {
        const is429 = status === 429;
        const delayMs = is429
          ? Math.max(err?.retryAfterMs ?? 0, Math.min(60_000, 15_000 * attempt))
          : baseDelayMs * Math.pow(2, attempt - 1);
        if (is429) onRateLimit?.(delayMs);
        await sleep(delayMs);
      }
    }
  }
}

function putR2Object(args) {
  return new Promise((resolvePromise, reject) => {
    let child;
    if (existsSync(LOCAL_WRANGLER_BIN)) {
      child = spawn(process.execPath, [LOCAL_WRANGLER_BIN, ...args.slice(1)], {
        cwd: SERVER_DIR,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } else if (process.platform === "win32") {
      child = spawn("npx", args.map(quoteWinArg), {
        cwd: SERVER_DIR,
        shell: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } else {
      child = spawn("npx", args, {
        cwd: SERVER_DIR,
        stdio: ["ignore", "pipe", "pipe"],
      });
    }

    let stderr = "";
    let stdout = "";
    child.stdout?.on("data", (chunk) => { stdout += chunk; });
    child.stderr?.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`wrangler exited with code ${code}: ${(stderr || stdout).trim()}`));
    });
  });
}

async function runPool(items, concurrency, fn) {
  let index = 0;
  let firstError = null;
  const workerCount = Math.min(concurrency, items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (!firstError) {
      const i = index++;
      if (i >= items.length) break;
      try {
        await fn(items[i]);
      } catch (err) {
        firstError ??= err;
        break;
      }
    }
  });
  await Promise.all(workers);
  if (firstError) throw firstError;
}

export async function runUpload(options = {}) {
  const bucket = options.bucket ?? DEFAULT_BUCKET;
  const tilesDir = resolve(options.dir ?? DEFAULT_TILES_DIR);
  const dryRun = Boolean(options.dryRun);
  const all = Boolean(options.all);
  const local = Boolean(options.local);
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  let uploader = options.uploader ?? null;
  let modeLabel = local ? "local" : "wrangler";
  if (!uploader && !dryRun) {
    if (!local) {
      const direct = await createDirectR2Uploader(bucket);
      if (direct) {
        // Wrap direct uploader so an expired OAuth token (401) refreshes via wrangler CLI seamlessly.
        let fellBackToWrangler = false;
        uploader = async (args, item) => {
          if (fellBackToWrangler) return putR2Object(args);
          try {
            return await direct(args, item);
          } catch (err) {
            if (err?.status === 401 || err?.status === 403) {
              fellBackToWrangler = true;
              return putR2Object(args);
            }
            throw err;
          }
        };
        modeLabel = "direct R2 API";
      }
    }
    if (!uploader) {
      uploader = putR2Object;
    }
  }

  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`Invalid --concurrency: ${concurrency} (expected positive integer)`);
  }
  if (!existsSync(tilesDir)) {
    throw new Error(`Tiles directory not found: ${tilesDir}`);
  }

  const manifestPath = join(tilesDir, local ? LOCAL_MANIFEST_FILENAME : MANIFEST_FILENAME);
  const previousHashes = all ? {} : loadManifest(manifestPath, bucket);

  const files = collectTileFiles(tilesDir).map((f) => ({
    ...f,
    key: toR2Key(f.relPath),
    contentType: contentTypeFor(f.relPath),
    sha256: sha256File(f.fullPath),
  }));

  const { toUpload, skipped } = diffManifest(files, previousHashes, { all });
  const { dataFiles, metaFiles } = partitionUploads(toUpload);

  if (toUpload.length === 0) {
    console.log(`upload-tiles: all ${files.length} files up to date in ${bucket} (${KEY_PREFIX})`);
    return { total: files.length, uploaded: 0, skipped: skipped.length, dryRun };
  }

  if (dryRun) {
    console.log(
      `upload-tiles [dry-run]: would upload ${toUpload.length} of ${files.length} files to ${bucket}/${KEY_PREFIX} (${skipped.length} unchanged, ${dataFiles.length} data + ${metaFiles.length} metadata)`,
    );
    for (const item of [...dataFiles, ...metaFiles]) {
      console.log(`  PUT ${bucket}/${item.key} (${item.contentType})`);
    }
    return { total: files.length, uploaded: toUpload.length, skipped: skipped.length, dryRun: true };
  }

  const nextHashes = {};
  for (const item of skipped) nextHashes[item.relPath] = item.sha256;

  let uploadedCount = 0;
  const totalToUpload = toUpload.length;
  let pausedUntilMs = 0;
  let lastRateLimitLogMs = 0;

  async function uploadOne(item) {
    const args = buildWranglerArgs({
      bucket,
      key: item.key,
      filePath: item.fullPath,
      contentType: item.contentType,
      cacheControl: CACHE_CONTROL,
      local,
    });
    await withRetries(
      async () => {
        const waitMs = pausedUntilMs - Date.now();
        if (waitMs > 0) await sleep(waitMs);
        return uploader(args, item);
      },
      {
        maxRetries,
        baseDelayMs: retryDelayMs,
        onRateLimit: (delayMs) => {
          const until = Date.now() + delayMs;
          if (until > pausedUntilMs) pausedUntilMs = until;
          if (Date.now() - lastRateLimitLogMs > 10_000) {
            lastRateLimitLogMs = Date.now();
            console.log(`upload-tiles: Cloudflare API rate limit (429), pausing ${Math.round(delayMs / 1000)}s...`);
          }
        },
      },
    );
    nextHashes[item.relPath] = item.sha256;
    uploadedCount++;
    if (uploadedCount % CHECKPOINT_EVERY === 0) {
      saveManifest(manifestPath, bucket, nextHashes);
    }
    if (uploadedCount === totalToUpload || uploadedCount % 25 === 0 || METADATA_ORDER.has(item.relPath)) {
      console.log(`upload-tiles: [${uploadedCount}/${totalToUpload}] ${item.key}`);
    }
  }

  console.log(
    `upload-tiles: uploading ${totalToUpload} of ${files.length} files to ${bucket}/${KEY_PREFIX} (${skipped.length} unchanged, concurrency ${concurrency}, ${modeLabel})`,
  );
  try {
    if (dataFiles.length > 0) {
      await runPool(dataFiles, concurrency, uploadOne);
    }
    if (metaFiles.length > 0) {
      await runPool(metaFiles, 1, uploadOne);
    }
  } finally {
    // Persist progress for all successfully uploaded/unchanged files so retries resume cleanly.
    if (Object.keys(nextHashes).length > 0) {
      saveManifest(manifestPath, bucket, nextHashes);
    }
  }

  console.log(`upload-tiles: done (${uploadedCount} uploaded, ${skipped.length} unchanged)`);
  return { total: files.length, uploaded: uploadedCount, skipped: skipped.length, dryRun: false };
}

async function main() {
  const { values } = parseArgs({
    options: {
      bucket: { type: "string", default: DEFAULT_BUCKET },
      dir: { type: "string", default: DEFAULT_TILES_DIR },
      "dry-run": { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      concurrency: { type: "string", default: String(DEFAULT_CONCURRENCY) },
      local: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }

  const concurrency = Number(values.concurrency);
  await runUpload({
    bucket: values.bucket,
    dir: values.dir,
    dryRun: values["dry-run"],
    all: values.all,
    concurrency,
    local: values.local,
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(`upload-tiles: ${err.message}`);
    process.exit(1);
  });
}
