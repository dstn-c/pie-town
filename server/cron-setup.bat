@echo off
rem Pie Town auto-publish, one-time setup: deploys the hourly Worker (cron\) and gives it and the
rem site the same random CRON_SECRET. Then run update.bat so the site picks up the secret.
cd /d "%~dp0"
call npm install --no-audit --no-fund
for /f "delims=" %%s in ('powershell -NoProfile -Command "$b = New-Object byte[] 36; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)"') do set CRON_SECRET=%%s
if "%CRON_SECRET%"=="" (echo Could not make a secret. & pause & exit /b 1)
echo.
echo === Deploying the hourly Worker (pie-town-cron)
cd cron
call npx wrangler deploy
if errorlevel 1 (echo Worker deploy failed. & pause & exit /b 1)
echo.
echo === Secret for the Worker
echo %CRON_SECRET%| npx wrangler secret put CRON_SECRET
cd ..
echo.
echo === Secret for the site
echo %CRON_SECRET%| npx wrangler pages secret put CRON_SECRET --project-name pie-town-routes
set CRON_SECRET=
echo.
echo Done. Now run update.bat so the site uses the secret.
pause
