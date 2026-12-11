# Pie Town — Garmin Connect IQ Data Field

A memory-lean Garmin Connect IQ Data Field (CIQ 3.2.0+) showing upcoming **Food** and **Water** resupply stops with live ETA and open / tight / closed status.

Works **out of the box on any ride** in the US & Canada via automatic **GPS-nearby mode (`auto`)**, or pin a specific published [pietown.bike](https://pietown.bike) route ID (e.g. `tour-divide-2027`, `unbound-xl-2026`) for route-mile mode.

Designed to fit comfortably inside the **Edge 530** (~28–32 KB Data Field / ~16–20 KB Background Service RAM), and also targeting `edge540`, `edge830`, `edge840`, `edge1030plus`, `edge1040`, and `edge1050`.

## Prerequisites

1. **Install the Connect IQ SDK & Edge 530 device profile**
   - Open the **Garmin Connect IQ SDK Manager**.
   - Ensure a current SDK is selected (writes `%APPDATA%\Garmin\ConnectIQ\current-sdk.cfg`).
   - On the **Devices** tab, download **Edge 530** (and any other Edge units you plan to target, e.g. `edge540`, `edge830`, `edge840`, `edge1030plus`, `edge1040`, `edge1050`).

2. **Generate a Connect IQ developer key**
   - In VS Code (**Monkey C: Generate a Developer Key**) or via OpenSSL:
     ```powershell
     openssl genrsa -out garmin_dev_key.pem 4096
     openssl pkcs8 -topk8 -inform PEM -outform DER -in garmin_dev_key.pem -out "$env:USERPROFILE\Documents\garmin_developer_key.der" -nocrypt
     ```
   - Save the key at `%USERPROFILE%\Documents\garmin_developer_key.der` (or point `GARMIN_DEV_KEY` to its path). Never commit your developer key.

## Build (Windows)

From `garmin\`:

```cmd
build.bat
```

This builds `garmin\bin\pie-town-edge530.prg` with `-w` (warnings enabled). To target another supported Edge device:

```cmd
build.bat edge540
```

## Sideload onto an Edge unit

1. Connect the Edge 530 (or other supported Edge) to your PC over USB.
2. Copy `garmin\bin\pie-town-edge530.prg` to `GARMIN\Apps\` on the device drive.
3. Safely eject and disconnect USB.
4. On the Edge, edit an Activity Profile data screen and add **Connect IQ → Pie Town**.
   - **Half-screen or full-screen field** (height ≥ 100 px): shows both **FOOD** and **WATER** blocks, state pills (`OPEN` / `TIGHT` / `CLSD` / `?`), distance (plus cardinal bearing such as `NE` in `auto` mode), ETA (`in XhYm`), close/open hint, and next-open fallback when the nearest stop is closed.
   - **Single-row field** (height < 100 px): shows the compact **FOOD** summary.

## Configure Settings

Open **Garmin Connect Mobile** (or Garmin Express) → **Edge 530** → **Activities & App Management** → **Data Fields** → **Pie Town** → **Settings**:

| Setting | Default | Description |
| --- | --- | --- |
| **Route ID (or auto)** (`routeId`) | `auto` | `auto` (or blank) uses automatic GPS-nearby stops; enter a published route slug on `pietown.bike` (e.g. `tour-divide-2027`, `unbound-xl-2026`) for route-mile mode |
| **Imperial units** (`imperial`) | `true` | Display miles (`mi`) when enabled, kilometers (`km`) when off |
| **Default speed (mph)** (`defaultSpeedMph`) | `10` | Fallback pace used until moving GPS speed is established |
| **Tight margin (min)** (`tightMarginMin`) | `30` | Marks a stop `TIGHT` when it closes within this many minutes of ETA |
| **Route length override (mi)** (`routeLengthMi`) | `0` | Route mode only: `0` uses `lastMile` from the feed header; set manually only if needed |

## Modes & How Sync / Offline Caching Work

A minimal `(:background)` service (`PieTownBg`) wakes every **5 minutes** (and immediately once GPS locks on first run) over your phone's Bluetooth connection and fetches a compact plain-text feed (`HTTP_RESPONSE_CONTENT_TYPE_TEXT_PLAIN`, never JSON, capped at 3500 chars) stored in `Application.Storage`.

### 1. Automatic GPS-Nearby Mode (`routeId = "auto"` or blank — default)
- Works on any ride with zero route setup.
- Rounds GPS coordinates to 2 decimal places (~1.1 km) for privacy and caching, and optionally includes moving heading (`0–359°`):
  ```
  GET https://pietown.bike/garmin/nearby?lat=<lat2>&lon=<lon2>&cat=FW[&hdg=<deg>]
  ```
- Response format (`v2`):
  ```
  v2|nearby|<lat3>|<lon3>
  <cat>|<lat4>|<lon4>|<name>|<spans>
  ```
- On-device evaluation runs **100% offline** using fast flat-earth distance & bearing, preferring stops ahead within `±110°` of travel direction (or within `1.5 km`) when moving, and showing cardinal direction (e.g. `2.4mi NE · in 15m`).

### 2. Named Route-Mile Mode (optional `routeId` override, e.g. `tour-divide-2027`)
- Fetches upcoming stops by route mile:
  ```
  GET https://pietown.bike/garmin/<routeId>?from=<mile>&limit=20&cat=FW
  ```
- Response format (`v1`):
  ```
  v1|<routeId>|<version>|<lastMile>
  <cat>|<routeMile>|<detourM>|<name>|<spans>
  ```
- Route progress uses `totalMile - distanceToDestination` when navigating a course, falling back to `elapsedDistance`.
