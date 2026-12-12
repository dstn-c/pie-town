@echo off
rem Pie Town: deploy the admin page + route server to pie-town-routes.pages.dev (production).
rem Double-click this file. Output also goes to deploy.log next to it.
cd /d "%~dp0"
echo Deploying Pie Town server to pie-town-routes.pages.dev ...
call node scripts\nav.mjs
if errorlevel 1 (echo Nav update failed; not deploying. & pause & exit /b 1)
call npx wrangler pages deploy --branch main > deploy.log 2>&1
set RC=%ERRORLEVEL%
type deploy.log
echo.
if %RC%==0 (echo Done. Open https://pietown.bike/admin/) else (echo Deploy failed with code %RC%. See deploy.log)
pause
