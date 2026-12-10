@echo off
rem Pie Town: load a prep-tool route file into the live database (keeps your edits).
rem Double-click to load ..\..\fc-steamboat.json, or drag any route .json onto this file.
rem Then press Publish on the admin page.
cd /d "%~dp0"
set FILE=%~1
if "%FILE%"=="" set FILE=%~dp0..\..\fc-steamboat.json
echo Loading %FILE% into the live database ...
call npm run seed -- "%FILE%" --remote > seed.log 2>&1
set RC=%ERRORLEVEL%
type seed.log
echo.
if %RC%==0 (echo Done. Open https://pie-town-routes.pages.dev/admin/ and press Publish.) else (echo Failed with code %RC%. See seed.log)
pause
