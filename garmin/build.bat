@echo off
setlocal EnableExtensions

pushd "%~dp0"

set "DEVICE=%~1"
if "%DEVICE%"=="" set "DEVICE=edge530"

set "SDK_CFG=%APPDATA%\Garmin\ConnectIQ\current-sdk.cfg"
if not exist "%SDK_CFG%" (
    echo ERROR: Connect IQ SDK config not found: %SDK_CFG%
    echo Install the Connect IQ SDK Manager and download a current SDK first.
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
        echo Install a JDK or add Java to PATH and re-run build.bat.
        popd
        exit /b 1
    )
)

set "DEV_KEY=%GARMIN_DEV_KEY%"
if "%DEV_KEY%"=="" set "DEV_KEY=%USERPROFILE%\Documents\garmin_developer_key.der"
if not exist "%DEV_KEY%" (
    echo ERROR: Developer key not found: "%DEV_KEY%"
    echo Generate a 4096-bit RSA PKCS#8 DER key via Connect IQ SDK Manager / VS Code Monkey C,
    echo or save it to "%USERPROFILE%\Documents\garmin_developer_key.der" ^(or set GARMIN_DEV_KEY^).
    popd
    exit /b 1
)

if not exist "bin" mkdir "bin"

set "OUT_PRG=bin\pie-town-%DEVICE%.prg"
echo Building Pie Town for %DEVICE% using %SDK_DIR%...
call "%MONKEYC%" -d "%DEVICE%" -f monkey.jungle -o "%OUT_PRG%" -y "%DEV_KEY%" -w
set "RC=%ERRORLEVEL%"

if not "%RC%"=="0" (
    echo Build failed ^(exit code %RC%^).
    echo If device "%DEVICE%" is missing, download it in the Connect IQ SDK Manager.
    popd
    exit /b %RC%
)

echo Built "%CD%\%OUT_PRG%"
popd
exit /b 0
