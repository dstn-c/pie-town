# Route data delivery to the Karoo

How the route data JSON (`docs/PLAN.md` §6) gets from the prep tool onto the
Karoo, and what the extension must do to find, download and load it. This answers
PLAN §3.4 "Load onto Karoo" and the §7 question "How does extension receive
route JSON in v0?" (issue #4).

**Decision (owner, 2026-12-08):**
- **Rider path (v0):** the extension downloads the route file over Wi-Fi from
  a static URL. It uses its own HTTP client. It downloads to a temp file,
  validates it, then renames it to `files/routes/<routeId>.v<version>.json`.
- **Developer path:** `adb push` into the same folder
  (`tools/prep/scripts/sideload.{sh,ps1}`).
- **Hosting:** a static file host. Cloudflare Pages (or R2) moves from v1 into v0.
- **Offline-first still holds.** Downloading happens before the ride, on Wi-Fi.
  On the ride the extension only reads local files and never needs a connection.

## Options considered

| Option | Rider effort | Verdict |
|---|---|---|
| **Extension downloads from a static URL over Wi-Fi (own HTTP client)** | Join Wi-Fi once, pick the route | **v0 rider path** |
| adb push into the extension's app-specific dir | USB cable, platform-tools, developer options | **Developer path** (same folder, same names) |
| karoo-ext `MakeHttpRequest` (Wi-Fi or Companion App over BT) | None | No for the route file: bodies capped at 100 kB. Keep for small v1/v2 status updates |
| adb push into shared storage (`/sdcard/Download`) | USB | No: since Android 11 an app can't read another app's non-media files there without the file picker |
| Share a file from the phone via the Companion App | — | Not available: Companion App sideloading accepts APKs only |
| Bundle JSON in the APK (`assets/`) | Rebuild + reinstall per data change | No; fine for a one-off field test |

### Findings

- **Extensions are ordinary Android apps in their own process.** "All third-party
  code is now run within the third-party's own application process"
  ([karoo-ext README](https://github.com/hammerheadnav/karoo-ext#methodologies)).
  An extension can therefore declare `INTERNET` and use OkHttp directly when
  the Karoo is on Wi-Fi. timklge's RouteGraph extension already does this: it
  downloads whole gzipped POI databases with its own OkHttp client
  (`NearbyPOIPbfDownloadService.kt`; see `docs/research/karoo-side.md` §2–3, PR #16).
- **karoo-ext's HTTP effect is for small payloads.** `OnHttpResponse.MakeHttpRequest`
  uses "Karoo's best network connection" (Wi-Fi, otherwise "if supported … via BT
  to a connected companion app"). Calls should be "limited in size (<100K…)", and
  `MAX_REQUEST_SIZE = 100_000` is documented as the "maximum for request/response
  body" ([KarooEvent.kt](https://github.com/hammerheadnav/karoo-ext/blob/main/lib/src/main/kotlin/io/hammerhead/karooext/models/KarooEvent.kt)).
  The route file is far bigger (see below). The companion-app fallback is the one
  thing it offers that OkHttp doesn't, and that is what v1/v2 status deltas need.
- **App-specific external storage needs no permission.** "On Android 4.4 (API
  level 19) or higher, your app doesn't need to request any storage-related
  permissions to access app-specific directories within external storage."
  Files there "are removed when your app is uninstalled"
  ([Android: app-specific storage](https://developer.android.com/training/data-storage/app-specific)).
  karoo-ext's `minSdk` is 23.
- **Shared storage is a dead end.** Non-media documents are reached through the
  Storage Access Framework, i.e. the system file picker
  ([storage overview](https://developer.android.com/training/data-storage)). On
  Android 11 apps "can no longer access files in any other app's dedicated,
  app-specific directory"
  ([Android 11 storage](https://developer.android.com/about/versions/11/privacy/storage)).
- **The Companion App only installs APKs.** Riders share an APK file or URL to
  the app and tap Install on the Karoo. This needs the latest Karoo generation and
  software 1.538.2049+
  ([Hammerhead](https://support.hammerhead.io/hc/en-us/articles/31576497036827-Companion-App-Sideloading)).
  The APK goes on this way, but route data has to come from the extension.
- **adb, for developers.** Developer options come from tapping Build Number 7 times
  ([Hammerhead](https://support.hammerhead.io/hc/en-us/articles/360058885393)).
  After that, enable USB debugging and use `adb install` / `adb push`
  ([DC Rainmaker](https://dcrainmaker.com/2021/02/how-to-sideload-android-apps-on-your-hammerhead-karoo-1-karoo-2.html)).
- **Karoo 2 and 3.** karoo-ext is supported on "the new Karoo and Karoo 2"
  ([Hammerhead FAQ](https://support.hammerhead.io/hc/en-us/articles/31150180125083-Hammerhead-Extensions)).
  Both have Wi-Fi. Their Android versions are not confirmed.

### File size

The Tour Divide is ~2,700 mi. With a 1 km corridor, expect roughly 1,000–2,500
POIs; the first live Overpass run will confirm. At ~270 bytes per POI
(synthetic POIs of realistic shape, compact JSON):

| Content | POIs | Compact | Gzipped |
|---|---|---|---|
| §6 as today | 1,000 | 270 KiB | 36 KiB |
| §6 as today | 2,500 | 680 KiB | 89 KiB |
| + precomputed UTC open intervals, 45-day window, 1/day | 2,500 | 3.3 MiB | 0.4 MiB |
| + precomputed UTC open intervals, 45-day window, 2/day | 2,500 | 5.9 MiB | 0.8 MiB |
| **Upper bound:** 60-day window, 2/day | 3,000 | **9.1 MiB** | **1.3 MiB** |

The interval rows assume the planned precomputed hours: every POI carries
`[startEpochSeconds, endEpochSeconds]` pairs for the race window. That
encoding is not designed yet. Water POIs will mostly have none, and
minutes-from-window-start would be about half the size. So plan for
**≤ 10 MiB raw and ≤ 1.5 MiB on the wire**. Consequences:

- This is fine for Wi-Fi with OkHttp, far beyond `MakeHttpRequest`'s 100 kB, and
  well under Cloudflare Pages' 25 MiB per-file limit
  ([limits](https://developers.cloudflare.com/pages/platform/limits/)).
- The extension should stream the download to disk and parse once at load. A
  10 MiB JSON parse on the Karoo should be measured before the field test. If it
  is slow, index the hours separately (a schema change, which goes through the
  Decisions log).
- `export-cli` prints raw and gzipped size on every run.

## Hosting

Any static host works. The default is Cloudflare Pages: free and scales to zero,
and the v2 backend lives there too. The prep tool writes the whole site:

```sh
cd tools/prep
npm run prep -- --gpx ~/routes/tour-divide.gpx --route-id tour-divide-2027   # → out/tour-divide-2027.json
node --experimental-strip-types --no-warnings src/export-cli.ts out/tour-divide-2027.json --publish-dir out/site
npx wrangler pages deploy out/site --project-name <project>                  # or drag-and-drop out/site in the dashboard
```

Layout (`publishPaths()`, `pagesHeaders()` in `tools/prep/src/export.ts`):

```
<base>/_headers
<base>/<routeId>/latest.json                 manifest, revalidated on every request
<base>/<routeId>/<routeId>.v<version>.json   route file, immutable
```

`latest.json` (`buildLatestManifest()` / `validateLatestManifest()`):

```json
{
  "routeId": "tour-divide-2027",
  "version": 7,
  "generatedAt": "2027-05-20T00:00:00Z",
  "file": "tour-divide-2027.v7.json",
  "bytes": 5871234,
  "sha256": "…64 hex…"
}
```

- `file` is relative to the manifest URL. It must be exactly
  `<routeId>.v<version>.json` for the manifest's own routeId and version, so a
  manifest can't point outside the route folder or at a mismatched file.
- `bytes` and `sha256` describe the **decoded** file. That is what lands on disk
  after the HTTP client has undone transfer compression.
- **Caching:** route files never change once published. `export-cli
  --publish-dir` refuses to overwrite a published version with different
  contents, so `Cache-Control: public, max-age=31536000, immutable` is safe.
  `latest.json` is `no-cache`, so a new version shows up at once. Pages allows one
  `*` per `_headers` pattern, so the file uses a broad `/*` rule plus a
  `/*/latest.json` rule that detaches (`! Cache-Control`) and replaces the
  header ([Pages headers](https://developers.cloudflare.com/pages/configuration/headers/)).
- **Content type and compression:** Pages serves `.json` as `application/json`.
  Cloudflare compresses `application/json` by default, choosing gzip, Brotli or
  Zstandard from the client's `Accept-Encoding`
  ([compression](https://developers.cloudflare.com/speed/optimization/content/compression/)).
  OkHttp adds `Accept-Encoding: gzip` by itself and transparently decompresses
  ([explainer](https://alexhilton.github.io/blog/2025/02/25/understanding-okhttp-gzip-compression)),
  so we upload plain JSON and get gzip on the wire. Don't set `Accept-Encoding`
  by hand, or OkHttp stops decompressing.
- **HTTPS only.** Android blocks cleartext HTTP by default for modern target SDKs.
- R2 with a public bucket works the same: upload the same tree and set
  `Cache-Control` per object.

## Extension contract

### Location and names

- Folder: `context.getExternalFilesDir("routes")`, which is
  `/sdcard/Android/data/<applicationId>/files/routes/`. Call it at startup so the
  folder exists (adb needs it too).
- Provisional applicationId: `io.github.dstnc.pietown` (`DEFAULT_PACKAGE` in
  `export.ts`; the scripts take `-Package` / `-p`).
- File name: `<routeId>.v<version>.json`. The regex is
  `^([a-z0-9][a-z0-9-]*)\.v([1-9][0-9]{0,8})\.json$`.
- Writers (downloader, adb scripts) write `<name>.tmp` and rename it into place,
  so a file with the final name is always complete. Everything else in the
  folder is ignored.
- Files are deleted when the extension is **uninstalled**. Updates keep them.

### Choosing a file

For a given `routeId`, the extension:

1. lists the folder and keeps the names matching the regex for that routeId;
2. tries them from the highest version down, parsing and validating each, and
   uses the first valid one;
3. counts a file as valid only if it passes the prep tool's checks
   (`validateRouteData`): §6 fields and types, `timezoneStrategy == "per-poi"`,
   unique POI ids, sorted by `routeMile`, **and** a `routeId`/`version` that
   matches its file name;
4. shows "no data for this route" if no file is valid, and never crashes.

`pickNewest()` in `export.ts` is the reference implementation; port its tests.
Ignore unknown JSON keys (`Json { ignoreUnknownKeys = true }`). Rescan at
startup, after a download, and when a route is loaded. Keep the newest 2 valid
versions per route and delete older ones.

### Downloading (rider path)

Use OkHttp (or `HttpURLConnection`) in the extension's own process. The manifest
needs `INTERNET` and `ACCESS_NETWORK_STATE`. Download only when the active
network is Wi-Fi (`NetworkCapabilities.TRANSPORT_WIFI`), and never block
anything on it.

1. `GET <base>/<routeId>/latest.json`. Reject it if `validateLatestManifest`
   would fail or its routeId differs from the one requested.
2. If `manifest.version` ≤ the newest valid local version, stop: already up to date.
3. `GET <base>/<routeId>/<manifest.file>`, streamed to `routes/<file>.tmp`.
4. Check the byte count and SHA-256 against the manifest, then parse and validate
   (rule 3 above). On any failure delete the `.tmp` and keep the current file.
5. Rename `.tmp` to `<file>`, prune old versions, and rescan.

Show the result in the UI: "Tour Divide 2027 v7, downloaded 2027-06-10", or the
error. Trigger it from a "Check for updates" button, and optionally
automatically when the extension starts on Wi-Fi.

Sketch:

```kotlin
suspend fun update(client: OkHttpClient, base: HttpUrl, routeId: String, dir: File): Int {
    val mUrl = base.newBuilder().addPathSegment(routeId).addPathSegment("latest.json").build()
    val m = json.decodeFromString<LatestManifest>(client.getString(mUrl)).also { it.requireValid(routeId) }
    val local = newestValidVersion(dir, routeId) ?: 0
    if (m.version <= local) return local
    val tmp = File(dir, "${m.file}.tmp")
    try {
        client.download(mUrl.resolve(m.file)!!, tmp)          // stream body to disk
        check(tmp.length() == m.bytes && tmp.sha256() == m.sha256) { "checksum mismatch" }
        checkNotNull(parseAndValidate(tmp, routeId, m.version)) { "invalid route data" }
        check(tmp.renameTo(File(dir, m.file))) { "rename failed" }
    } finally {
        tmp.delete()                                           // no-op after a successful rename
    }
    pruneOld(dir, routeId, keep = 2)
    return m.version
}
```

### Developer path (adb)

```sh
./scripts/sideload.sh out/tour-divide-2027.json            # macOS/Linux
.\scripts\sideload.ps1 out\tour-divide-2027.json           # Windows
```

The scripts:
- validate and stage the file with `export-cli.ts`;
- find adb (`$ADB`, `PATH`, the Android Studio SDK);
- check the device, the package, and that `files/` exists ("open the
  extension once" if it doesn't; on Android 11+ a folder the shell creates may
  not be readable by the app);
- push to `.tmp`, `mv` it into place, and verify size and SHA-256;
- keep the newest 2 versions.

The extension can't tell a sideloaded file from a downloaded one.

## Open question: how the rider picks a route / URL

Typing a URL on the Karoo is awkward, so this is left open. Options:

1. **Baked-in base URL + routeId picker.** The APK ships with the project's
   Pages URL. The extension fetches a small `<base>/index.json` (a list of
   `{routeId, name}`; not built yet) and the rider picks from a list. Simplest
   for riders, but it ties riders to routes we publish. A build flavor or a
   hidden setting can override the base for testing.
2. **Settings screen with a text field** for the base URL or route URL,
   prefilled with the default. Flexible but fiddly on the Karoo keyboard.
3. **QR code** on a web page or the prep report. As far as we know the Karoo has
   no camera, so the phone would have to scan it and hand the URL over. The
   Companion App only passes APKs today, so this needs a way we don't have yet
   (unverified; check before choosing).
4. **Route matching picks it automatically.** Once a route is loaded on the Karoo
   (PLAN §4.1), match its name or geometry against `index.json`. This pairs with
   option 1.

The download code doesn't depend on the choice: everything above takes a base
URL and a routeId.


## Update URL in the route file (decided 2026-12-09)

The route file names its own manifest: `"updateUrl": "<base>/<routeId>/latest.json"`
(prep `--update-base <base>`). The first copy reaches the Karoo once (adb push today, a
picker later); from then on the extension keeps it current:

- It checks `updateUrl` at start, every 30 min, and on demand from the status screen,
  whenever there is a connection. The manifest goes through karoo-ext `MakeHttpRequest`
  (Wi-Fi or the phone over BT).
- A newer version under 90 kB goes the same way, so it can arrive mid-ride over the phone.
  Bigger files use the app's own HTTP client and need Wi-Fi.
- Downloads go to `files/routes/<name>.tmp`, are checked (bytes, SHA-256, parse,
  routeId/version) and renamed; the two newest versions are kept.
- Active file: the routeId of the most recently written file (so a new `adb push` switches
  routes), at its highest version.
