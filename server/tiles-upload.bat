@echo off
rem Pie Town: build Karoo tile lists/hours/regions and upload changed tiles to R2.
rem Pass flags like --dry-run or --all if needed (forwarded to upload-tiles.mjs).
cd /d "%~dp0"
echo === Building tile metadata (squares, hours, regions)
call node scripts\squares-list.mjs
if errorlevel 1 (echo squares-list failed. & pause & exit /b 1)
call node --experimental-strip-types --no-warnings scripts\hours-spans.ts
if errorlevel 1 (echo hours-spans failed. & pause & exit /b 1)
call node scripts\regions.mjs
if errorlevel 1 (echo regions failed. & pause & exit /b 1)
echo.
echo === Uploading changed tiles to R2
call node scripts\upload-tiles.mjs %*
if errorlevel 1 (echo Tile upload failed. & pause & exit /b 1)
echo.
pause
