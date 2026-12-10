@echo off
rem Store the Strava app Client Secret in Cloudflare (for rider sign-in on /my/).
rem Paste it when asked; it is not shown or saved anywhere else.
cd /d "%~dp0"
call npx wrangler pages secret put STRAVA_CLIENT_SECRET --project-name pie-town-routes
echo.
echo Done. Run update.bat if you have not deployed this version yet.
pause
