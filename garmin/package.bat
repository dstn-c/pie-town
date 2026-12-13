@echo off
setlocal EnableExtensions

pushd "%~dp0"

set "SDK_CFG=%APPDATA%\Garmin\ConnectIQ\current-sdk.cfg"
if not exist "%SDK_CFG%" (
    echo ERROR: Connect IQ SDK config not found: %SDK_CFG%
    popd
    exit /b 1
)

set "SDK_DIR="
set /p SDK_DIR=<"%SDK_CFG%"
if "%SDK_DIR%"=="" (
    echo ERROR: %SDK_CFG% is empty.
    popd
    exit /b 1
)
if "%SDK_DIR:~-1%"=="\" set "SDK_DIR=%SDK_DIR:~0,-1%"

set "MONKEYC=%SDK_DIR%\bin\monkeyc.bat"
if not exist "%MONKEYC%" (
    echo ERROR: monkeyc.bat not found at "%MONKEYC%".
    popd
    exit /b 1
)

where java >nul 2>&1
if errorlevel 1 (
    if exist "%JAVA_HOME%\bin\java.exe" (
        set "PATH=%JAVA_HOME%\bin;%PATH%"
    ) else if exist "C:\Program Files\Android\Android Studio\jbr\bin\java.exe" (
        set "PATH=C:\Program Files\Android\Android Studio\jbr\bin;%PATH%"
    ) else (
        echo ERROR: java.exe not found on PATH, JAVA_HOME, or Android Studio JBR.
        popd
        exit /b 1
    )
)

set "DEV_KEY=%GARMIN_DEV_KEY%"
if "%DEV_KEY%"=="" set "DEV_KEY=%USERPROFILE%\Documents\garmin_developer_key.der"
if not exist "%DEV_KEY%" (
    echo ERROR: Developer key not found: "%DEV_KEY%"
    popd
    exit /b 1
)

if not exist "bin" mkdir "bin"

set "OUT_IQ=bin\pie-town.iq"
echo Exporting signed Connect IQ store package "%OUT_IQ%" using %SDK_DIR%...
call "%MONKEYC%" -e -r -f monkey.jungle -o "%OUT_IQ%" -y "%DEV_KEY%" -w -l 3
set "RC=%ERRORLEVEL%"

if not "%RC%"=="0" (
    echo Export failed ^(exit code %RC%^).
    popd
    exit /b %RC%
)

echo Exported "%CD%\%OUT_IQ%"
popd
exit /b 0
