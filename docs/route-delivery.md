# Route data delivery to the Karoo

How the route data JSON (`docs/PLAN.md` §6) gets from the prep tool onto the
Karoo, and what the extension must do to find and load it. Answers PLAN §3.4
"Load onto Karoo" and the §7 question "How does extension receive route JSON
in v0 (sideload file vs. URL download)?" (issue #4).

**Summary:** v0 = adb push of `<routeId>.v<version>.json` into the extension's
app-specific external files dir. v1 = the extension downloads a newer version
from a static URL when it has a connection; the files dir and naming stay the
same, so the download just drops another file in the same folder.

## Options considered

| Option | Works offline at the start | Rider effort | Verdict |
|---|---|---|---|
| **adb push into the extension's app-specific dir** | Yes | USB cable + computer with platform-tools (already needed to develop/sideload the APK) | **v0** |
| adb push into shared storage (`/sdcard/Download`) | Yes | Same | No: since Android 11, an app can't read another app's non-media files there without the file picker (SAF) or all-files access |
| `adb shell run-as <pkg>` into internal storage | Yes | Same | Debug builds only; fallback for development |
| Bundle the JSON in the APK (`assets/`) | Yes | Rebuild + reinstall per data change | No: couples data edits to releases |
| Download via karoo-ext `MakeHttpRequest` | Needs Wi-Fi or phone link once | None | **v1** (size limit, see below) |
| Direct HTTP from the extension over Wi-Fi (`INTERNET` permission, OkHttp/`HttpURLConnection`) | Needs Wi-Fi once | Join Wi-Fi | v1 alternative for files over 100 kB; unverified on Karoo |
| Share file from phone through the Companion App | — | — | Not available: Companion App sideloading takes APKs only |

### Findings

- **Extensions are ordinary Android apps in their own process.** "all third-party
  code is now run within the third-party's own application process"
  ([karoo-ext README](https://github.com/hammerheadnav/karoo-ext#methodologies)).
  So normal Android storage rules apply to the extension.
- **App-specific external storage needs no permission and is ours alone.**
  "On Android 4.4 (API level 19) or higher, your app doesn't need to request any
  storage-related permissions to access app-specific directories within external
  storage." Files there "are removed when your app is uninstalled"
  ([Android: app-specific storage](https://developer.android.com/training/data-storage/app-specific)).
  karoo-ext's `minSdk` is 23 (`lib/build.gradle.kts`), so this holds on every
  device karoo-ext supports.
- **Shared storage is a dead end on newer Android.** Documents and other
  non-media files in shared storage are accessed through the Storage Access
  Framework, i.e. the system file picker
  ([Android: storage overview](https://developer.android.com/training/data-storage));
  a picker is not something a rider wants to drive on a Karoo. On Android 11
  "apps can no longer access files in any other app's dedicated, app-specific
  directory" and the picker can't open `Android/data/`
  ([Android 11 storage changes](https://developer.android.com/about/versions/11/privacy/storage)).
  These restrictions are on *apps*; adb's shell user writing into
  `Android/data/<pkg>/` is the usual developer workflow and is what we rely on.
- **adb is the established way onto a Karoo.** Developer options are enabled by
  tapping Build Number 7 times
  ([Hammerhead support](https://support.hammerhead.io/hc/en-us/articles/360058885393)),
  then USB debugging, then `adb install` / `adb push`
  ([DC Rainmaker sideload guide, K1/K2](https://dcrainmaker.com/2021/02/how-to-sideload-android-apps-on-your-hammerhead-karoo-1-karoo-2.html)).
  The owner already does this from Android Studio for Effort Fields.
- **Companion App sideloading is for APKs only.** You share an APK file or URL to
  the Companion App and press Install on the Karoo; it is "only available for the
  latest generation of Karoo" and needs Karoo software 1.538.2049+
  ([Hammerhead: Companion App sideloading](https://support.hammerhead.io/hc/en-us/articles/31576497036827-Companion-App-Sideloading)).
  No route-data path there.
- **karoo-ext can make HTTP requests (v1).** `OnHttpResponse.MakeHttpRequest`
  "Make[s] an HTTP request via Karoo's best network connection. A wifi connection
  will be used if connected, otherwise, if supported, the request can be
  performed via BT to a connected companion app." Calls "should be limited in
  size (<100K…)", with `MAX_REQUEST_SIZE = 100_000` documented as the "maximum
  for request/response body", and `waitForConnection` (default true) queues the
  request until a connection appears
  ([KarooEvent.kt](https://github.com/hammerheadnav/karoo-ext/blob/main/lib/src/main/kotlin/io/hammerhead/karooext/models/KarooEvent.kt),
  added in karoo-ext [#3](https://github.com/hammerheadnav/karoo-ext/pull/3), Oct 2024;
  the sample app's `makeHttpRequest` in `app/.../MainViewModel.kt` shows usage).
  The library code enforces the cap on the request body only; whether the Karoo
  side truncates or rejects larger responses is unverified.
- **Karoo 2 vs Karoo 3.** Hammerhead says karoo-ext "will be supported on the new
  Karoo and Karoo 2 devices"
  ([Hammerhead Extensions FAQ](https://support.hammerhead.io/hc/en-us/articles/31150180125083-Hammerhead-Extensions)).
  The adb path below works the same on both; the Android version of each was not
  confirmed from a primary source (the sideload script prints the device's API
  level so we learn it on first use).

### Size of a Tour Divide file

The Tour Divide is ~2,700 mi with ~40–50 towns, a handful of them large
(Banff, Whitefish, Helena, Butte, Steamboat, Breckenridge, Salida, Silver City),
plus rural water points and campgrounds. With a 1 km corridor, expect roughly
**1,000–2,500 POIs** (to be confirmed by the first live Overpass run).

Measured with synthetic POIs of realistic shape (`prepareExport`, gzip -9):

| POIs | Pretty JSON | Compact JSON | Compact, gzipped |
|---|---|---|---|
| 1,000 | 381 KiB | 270 KiB | 36 KiB |
| 2,500 | 959 KiB | 680 KiB | 89 KiB |

About 270 bytes per POI compact; real names are more varied than the synthetic
ones, so expect gzip to land nearer 5× than 7.5×. Consequences:

- **v0 (adb):** size is irrelevant. Ship compact JSON uncompressed so the file is
  readable with `adb shell cat` and parses with no extra code. Parsing < 1 MB
  once at startup is cheap.
- **v1 (download):** the full file is close to or over karoo-ext's 100 kB HTTP
  body limit even gzipped. Plan for gzip plus one of: per-segment files, deltas
  since a version (the v2 `GET /status?since=` design), or direct HTTP over Wi-Fi
  for the full file. `export-cli` prints both sizes on every run so we see where
  real routes land.

## v0 contract (what the extension implements)

### Location

```
/sdcard/Android/data/<applicationId>/files/routes/
```

In Kotlin: `context.getExternalFilesDir("routes")`. Call it once at startup
(e.g. in the extension service's `onCreate` and in the main activity): that
creates the folder so adb can write into it. The sideload scripts refuse to
push if `files/` doesn't exist yet, because on Android 11+ a folder created by
the shell user under `Android/data/` may not be readable by the app.

Provisional applicationId: `io.github.dstnc.pietown` (`DEFAULT_PACKAGE` in
`tools/prep/src/export.ts`; scripts take `-Package` / `-p`). Change it in both
places when the Android project is created.

Files there are deleted when the extension is **uninstalled** (an update that
keeps the signing key does not delete them). After reinstalling, push again.

### File names

```
<routeId>.v<version>.json        e.g. tour-divide-2027.v3.json
```

- `routeId`: `^[a-z0-9][a-z0-9-]*$`; `version`: positive integer, no leading
  zeros. Regex: `^([a-z0-9][a-z0-9-]*)\.v([1-9][0-9]{0,8})\.json$`.
- Contents: compact UTF-8 JSON exactly as in PLAN §6, newline-terminated.
- Anything else in the folder (`*.tmp`, `*.json.gz`, notes) is ignored. The
  scripts push to `<name>.tmp` and then `mv` it into place, so a file with the
  final name is always complete.

### Choosing a file

For a given `routeId` (from route matching, PLAN §4.1):

1. List the folder; keep names matching the regex with that `routeId`.
2. Try them from the highest version down. Parse and validate each; the first
   one that passes wins.
3. A file is valid if it passes the same checks as the prep tool
   (`validateRouteData` in `tools/prep/src/export.ts`): §6 fields and types,
   `timezoneStrategy == "per-poi"`, unique POI ids, POIs sorted by `routeMile`,
   **and** its `routeId`/`version` equal those in its file name.
4. If none is valid, behave as "no data for this route" and say so on screen.
   Never crash on a bad file.

`pickNewest()` in `tools/prep/src/export.ts` is the reference implementation,
with tests in `tools/prep/test/export.test.ts`; port those cases to the Kotlin
unit tests. Unknown JSON keys must be ignored (`Json { ignoreUnknownKeys = true }`)
so the schema can grow; the prep tool warns about them.

Rescan the folder when the extension starts and when a ride/route is loaded;
no file watcher needed for v0. The scripts keep the newest 2 versions per
route by default (`--keep` / `-Keep`), so a bad push can be undone by deleting
the newest file.

Sketch:

```kotlin
val FILE_RE = Regex("""^([a-z0-9][a-z0-9-]*)\.v([1-9][0-9]{0,8})\.json$""")

fun loadRoute(context: Context, routeId: String): RouteData? {
    val dir = context.getExternalFilesDir("routes") ?: return null
    return dir.listFiles().orEmpty()
        .mapNotNull { f -> FILE_RE.matchEntire(f.name)?.let { m -> Triple(f, m.groupValues[1], m.groupValues[2].toInt()) } }
        .filter { (_, id, _) -> id == routeId }
        .sortedByDescending { (_, _, v) -> v }
        .firstNotNullOfOrNull { (f, _, v) ->
            runCatching { json.decodeFromString<RouteData>(f.readText()) }.getOrNull()
                ?.takeIf { it.routeId == routeId && it.version == v && it.isValid() }
        }
}
```

## Owner workflow (v0)

```sh
cd tools/prep
npm run prep -- --gpx ~/routes/tour-divide.gpx --route-id tour-divide-2027   # → out/tour-divide-2027.json
# edit hours etc. in out/tour-divide-2027.json if needed
./scripts/sideload.sh out/tour-divide-2027.json            # macOS/Linux
.\scripts\sideload.ps1 out\tour-divide-2027.json           # Windows (PowerShell)
```

The scripts:

1. validate and stage the file with `src/export-cli.ts` (writes
   `out/device/<routeId>.v<version>.json`, compact) — an invalid file never
   reaches the device;
2. find adb (`$ADB`, `PATH`, then the Android Studio SDK folder, e.g.
   `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`), check there is one
   authorized device, print its model and API level, and check the extension is
   installed and its `files/` folder exists;
3. push to `<name>.tmp`, `mv` into place, verify size and SHA-256 (size only if
   the device has no `sha256sum`);
4. delete older versions beyond `--keep` (default 2) and list the folder.

Re-running the prep tool bumps `version`, so the new file never overwrites the
one the extension is using; the extension switches on its next rescan.

## v1: download when online

Same folder, same names, same selection rule; the download is just another
writer:

- The extension knows a URL per route (e.g. `https://<pages-host>/routes/<routeId>/latest.json`
  → `{ "version": 7, "url": ".../tour-divide-2027.v7.json.gz", "sha256": "…" }`).
- When a connection is available (`MakeHttpRequest` with `waitForConnection = true`
  is a natural fit), fetch the small `latest.json`; if its version is higher
  than the newest valid local file, download, verify, write `<name>.tmp`, rename.
- Never block the ride on it: the newest local file stays in use until a newer
  one is complete and valid.
- Open point: full-file size vs the 100 kB HTTP limit (see above).
