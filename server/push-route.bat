@echo off
rem Pie Town: download a route's latest published file and push it to the Karoo over USB.
rem   push-route.bat                    -> tour-divide-2027
rem   push-route.bat fc-steamboat       -> any route id
rem The Karoo must be plugged in with USB debugging on. Then tap Reload in the Pie Town app.
setlocal
set ROUTE=%~1
if "%ROUTE%"=="" set ROUTE=tour-divide-2027
set ADB=%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe
set OUT=%TEMP%\pie-town-%ROUTE%.json
echo Downloading the latest %ROUTE% from pie-town-routes.pages.dev ...
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; $base='https://pie-town-routes.pages.dev/%ROUTE%/'; $m = Invoke-RestMethod ($base + 'latest.json') -Headers @{'Cache-Control'='no-cache'}; Invoke-WebRequest ($base + $m.file) -OutFile '%OUT%' -UseBasicParsing; $len=(Get-Item '%OUT%').Length; if ($len -ne $m.bytes) { throw ('size ' + $len + ' != ' + $m.bytes) }; $sha=(Get-FileHash '%OUT%' -Algorithm SHA256).Hash.ToLower(); if ($sha -ne $m.sha256) { throw 'sha256 mismatch' }; Write-Host ('Got ' + $m.file + ' (v' + $m.version + ', ' + [math]::Round($len/1024) + ' KB), checksum ok')"
if errorlevel 1 (echo Download failed. & pause & exit /b 1)
echo Pushing to the Karoo ...
"%ADB%" push "%OUT%" /sdcard/Android/data/dev.pietown/files/route.json
if errorlevel 1 (echo adb push failed: is the Karoo plugged in with USB debugging on? & pause & exit /b 1)
echo.
echo Done. On the Karoo, open Pie Town and tap Reload route file.
pause
