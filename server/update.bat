@echo off
rem Pie Town: apply new database migrations and deploy the server (production).
rem Double-click after new server code arrives. Answer y if wrangler asks to apply migrations.
cd /d "%~dp0"
call npm install --no-audit --no-fund
echo.
echo === Database migrations
call npx wrangler d1 migrations apply pie-town --remote
if errorlevel 1 (echo Migrations failed; not deploying. & pause & exit /b 1)
echo.
echo === Deploy
call node scripts\squares-list.mjs
call node --experimental-strip-types --no-warnings scripts\hours-spans.ts
call node scripts\regions.mjs
call npx wrangler pages deploy --branch main
echo.
pause
