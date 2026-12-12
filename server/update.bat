@echo off
rem Pie Town: apply new database migrations and deploy the server (production).
rem Double-click after new server code arrives. Answer y if wrangler asks to apply migrations.
rem Stop-map tiles live in R2 and are updated separately via tiles-upload.bat (pass --with-tiles to include them here).
cd /d "%~dp0"
call npm install --no-audit --no-fund
echo.
echo === Database migrations
call npx wrangler d1 migrations apply pie-town --remote
if errorlevel 1 (echo Migrations failed; not deploying. & pause & exit /b 1)
if /i "%~1"=="--with-tiles" (
  echo.
  echo === Building and uploading tiles
  call node scripts\squares-list.mjs
  if errorlevel 1 (echo squares-list failed; not deploying. & pause & exit /b 1)
  call node --experimental-strip-types --no-warnings scripts\hours-spans.ts
  if errorlevel 1 (echo hours-spans failed; not deploying. & pause & exit /b 1)
  call node scripts\regions.mjs
  if errorlevel 1 (echo regions failed; not deploying. & pause & exit /b 1)
  call node scripts\upload-tiles.mjs
  if errorlevel 1 (echo upload-tiles failed; not deploying. & pause & exit /b 1)
) else (
  echo.
  echo Note: stop-map tiles are updated separately via tiles-upload.bat.
)
echo.
echo === Site nav
call node scripts\nav.mjs
if errorlevel 1 (echo Nav update failed; not deploying. & pause & exit /b 1)
echo.
echo === Deploy
call npx wrangler pages deploy --branch main
echo.
pause
