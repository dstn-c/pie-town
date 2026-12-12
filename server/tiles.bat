@echo off
rem Cut the OpenStreetMap extracts into map tiles for the website, Karoo, and Garmin.
rem Uses the extracts from run-extract.bat (pie-town\tools\prep\.cache\osm). Then run tiles-upload.bat.
cd /d "%~dp0..\tools\prep"
call npm install --no-audit --no-fund
call npm run tiles -- --all --from "%~dp0..\..\pie-town\tools\prep\.cache\osm"
echo.
echo Done. Now run tiles-upload.bat to upload changed tiles to R2.
pause
