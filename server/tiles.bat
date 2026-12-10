@echo off
rem Cut the OpenStreetMap extracts into map tiles for "Add route" on the admin page.
rem Uses the extracts from run-extract.bat (pie-town\tools\prep\.cache\osm). Then run update.bat.
cd /d "%~dp0..\tools\prep"
call npm install --no-audit --no-fund
call npm run tiles -- --all --from "%~dp0..\..\pie-town\tools\prep\.cache\osm"
echo.
echo Done. Now run update.bat to deploy the tiles.
pause
