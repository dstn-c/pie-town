# Pie Town — Garmin Connect IQ Data Field

A memory-lean Garmin Connect IQ Data Field (CIQ 3.2.0+) showing upcoming **Food** and **Water** resupply stops along a published [pietown.bike](https://pietown.bike) route, including live ETA and open / tight / closed status.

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
build.bat edge1040
```

## Sideload onto an Edge unit

1. Connect the Edge 530 (or other supported Edge) to your PC over USB.
2. Copy `garmin\bin\pie-town-edge530.prg` to `GARMIN\Apps\` on the device drive.
3. Safely eject and disconnect USB.
4. On the Edge, edit an Activity Profile data screen and add **Connect IQ → Pie Town**.
   - **Half-screen or full-screen field** (height ≥ 100 px): shows both **FOOD** and **WATER** blocks, state pills (`OPEN` / `TIGHT` / `CLSD` / `?`), distance, ETA (`in XhYm`), close/open hint, and next-open fallback when the nearest stop is closed.
   - **Single-row field** (height < 100 px): shows the compact **FOOD** summary.

## Configure Settings

Open **Garmin Connect Mobile** (or Garmin Express) → **Edge 530** → **Activities & App Management** → **Data Fields** → **Pie Town** → **Settings**:

| Setting | Default | Description |
| --- | --- | --- |
| **Route ID** (`routeId`) | `unbound-xl-2026` | Published route slug on `pietown.bike` |
| **Imperial units** (`imperial`) | `true` | Display miles (`mi`) when enabled, kilometers (`km`) when off |
| **Default speed (mph)** (`defaultSpeedMph`) | `10` | Fallback pace used until moving GPS speed is established |
| **Tight margin (min)** (`tightMarginMin`) | `30` | Marks a stop `TIGHT` when it closes within this many minutes of ETA |
| **Route length override (mi)** (`routeLengthMi`) | `0` | `0` uses `lastMile` from the feed header; set manually only if needed |

## How Sync & Offline Caching Work

- A minimal `(:background)` service (`PieTownBg`) wakes every **10 minutes** when `routeId` is set and requests the compact plain-text feed over your phone's Bluetooth connection:
  ```
  GET https://pietown.bike/garmin/<routeId>?from=<mile>&limit=20&cat=FW
  ```
- The response is plain text (`HTTP_RESPONSE_CONTENT_TYPE_TEXT_PLAIN`, never JSON) capped at 3500 chars and stored raw in `Application.Storage` (`feedText`, `feedRoute`, `feedAtMin`).
- Once synced, all ETA and open/closed evaluations run **100% offline** on the Edge using UTC epoch-minute open spans.
- Route progress uses `totalMile - distanceToDestination` when navigating a course, falling back to `elapsedDistance`.
