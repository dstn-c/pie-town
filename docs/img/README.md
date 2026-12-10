# Screenshots

Images for the top-level README. Once a file is here, uncomment its line in the
**Screenshots** section of `README.md`.

| File | What to capture |
|------|-----------------|
| `karoo-resupply.png` | A ride page with the **Resupply** field, full width (next food and water with OPEN / TIGHT / CLOSED) |
| `karoo-stops-ahead.png` | A ride page with the **Stops ahead** field, a third of the page or more |
| `karoo-map-pins.png` | The Karoo map while navigating, with Pie Town pins and a gold detour line |
| `karoo-status.png` | The **Pie Town** app status screen with a navigated route and stops found |
| `site-my.png` | The website's **/my/** page (signed in; no private route names in view) |

## Capturing the Karoo screen

1. On the Karoo, turn on developer mode and USB debugging (as for installing the app).
2. Plug it into the PC with USB and check it shows up: `adb devices`.
3. Open the screen you want, then:

   ```
   adb exec-out screencap -p > karoo-resupply.png
   ```

   On Windows PowerShell, `>` can corrupt binary output; use `cmd /c` instead:
   `cmd /c "adb exec-out screencap -p > karoo-resupply.png"`. If adb isn't on PATH it is
   usually `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`.

Or, in Android Studio, use the camera (screenshot) button in **Logcat** or **Running
Devices**, or Device Explorer, and save the PNG here.

Field screenshots look best with the Karoo navigating a real route (a short test route near
a town works). Avoid screenshots that show your home location on the map.

## Capturing the website

Any browser screenshot, cropped to the page, about 1200 px wide.
