<#
.SYNOPSIS
  DEVELOPER TOOL: push a route data JSON onto a Karoo over adb (USB debugging on).

.DESCRIPTION
  Riders get route data by Wi-Fi download (export-cli.ts --publish-dir + static
  host). This puts the same file in the same folder without a server, for
  development and testing. Contract with the extension: docs/route-delivery.md.

  Steps: validate + stage (src/export-cli.ts) -> check device and package ->
  push to <name>.tmp -> mv into place (the extension never sees a partial
  file) -> verify size and SHA-256 -> optional pruning -> list the routes dir.

.PARAMETER Path
  Route data JSON written by the prep tool, e.g. out\tour-divide-2027.json.
.PARAMETER Package
  Extension applicationId (default io.github.dstnc.pietown, or $env:PIE_TOWN_PACKAGE).
.PARAMETER Serial
  adb device serial, if more than one device is connected.
.PARAMETER Keep
  After a successful push, delete older versions of this route, keeping the
  newest N (default 2; 0 = never delete).
.PARAMETER ForceMkdir
  Create the extension's files dir even if it doesn't exist yet.

.EXAMPLE
  cd tools\prep
  .\scripts\sideload.ps1 out\tour-divide-2027.json
  (If scripts are blocked: powershell -ExecutionPolicy Bypass -File .\scripts\sideload.ps1 out\tour-divide-2027.json)
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, Position = 0)] [string] $Path,
  [string] $Package = $(if ($env:PIE_TOWN_PACKAGE) { $env:PIE_TOWN_PACKAGE } else { 'io.github.dstnc.pietown' }),
  [string] $Serial = '',
  [ValidateRange(0, 1000)] [int] $Keep = 2,
  [switch] $ForceMkdir
)
Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'

function Fail([string] $msg) { Write-Host "Error: $msg" -ForegroundColor Red; exit 1 }

if ($Package -notmatch '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$') { Fail "invalid package name: $Package" }
$prepDir = Split-Path -Parent $PSScriptRoot
$src = (Resolve-Path -LiteralPath $Path).Path

# adb: $env:ADB, PATH, then the Android Studio SDK locations.
$adbBin = $env:ADB
if (-not $adbBin) {
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  $candidates = @()
  if ($cmd) { $candidates += $cmd.Source }
  if ($env:ANDROID_HOME) { $candidates += Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe' }
  if ($env:ANDROID_SDK_ROOT) { $candidates += Join-Path $env:ANDROID_SDK_ROOT 'platform-tools\adb.exe' }
  if ($env:LOCALAPPDATA) { $candidates += Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe' }
  $adbBin = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
  if (-not $adbBin) { Fail 'adb not found. Install Android platform-tools (Android Studio > SDK Manager) or set $env:ADB' }
}

function Invoke-Adb {
  # Windows PowerShell 5.1 turns redirected native stderr into errors; don't let 'Stop' throw on them.
  $ErrorActionPreference = 'Continue'
  $a = @()
  if ($Serial) { $a += @('-s', $Serial) }
  $a += $args
  $out = & $adbBin @a 2>&1
  return [pscustomobject]@{ Ok = ($LASTEXITCODE -eq 0); Out = (($out | ForEach-Object { "$_" }) -join "`n").Replace("`r", '') }
}

# adb shell drops the remote exit status on old devices; print it and check.
function Invoke-Shell([string] $command) {
  $r = Invoke-Adb shell "$command ; echo __rc=`$?"
  $i = $r.Out.LastIndexOf('__rc=')
  if ($i -lt 0) { return [pscustomobject]@{ Ok = $false; Out = $r.Out } }
  $rc = $r.Out.Substring($i + 5).Trim()
  return [pscustomobject]@{ Ok = ($rc -eq '0'); Out = $r.Out.Substring(0, $i).TrimEnd() }
}

# 1. Validate and stage.
Push-Location $prepDir
try {
  $stagedOut = & node --experimental-strip-types --no-warnings src/export-cli.ts $src
  if ($LASTEXITCODE -ne 0) { Fail 'route data failed validation (see above)' }
} finally { Pop-Location }
$staged = @($stagedOut)[-1].Trim()
if (-not [System.IO.Path]::IsPathRooted($staged)) { $staged = Join-Path $prepDir $staged }
$name = Split-Path -Leaf $staged
if ($name -notmatch '^([a-z0-9][a-z0-9-]*)\.v[1-9][0-9]*\.json$') { Fail "unexpected staged file name: $name" }
$routeId = $Matches[1]
$dir = "/sdcard/Android/data/$Package/files/routes"

# 2. Device and package.
$state = Invoke-Adb get-state
if (-not $state.Ok -or $state.Out.Trim() -ne 'device') {
  Fail "no single authorized adb device ($($state.Out.Trim())). Enable USB debugging, accept the prompt on the Karoo, or pass -Serial (see: adb devices)"
}
$model = (Invoke-Shell 'getprop ro.product.model').Out.Trim()
$sdk = (Invoke-Shell 'getprop ro.build.version.sdk').Out.Trim()
Write-Host "Device: $model (Android API $sdk)"
if (-not (Invoke-Shell "pm path $Package").Ok) { Write-Warning "package $Package is not installed; the file is useless until it is" }
if (-not (Invoke-Shell "test -d /sdcard/Android/data/$Package/files").Ok) {
  if ($ForceMkdir) {
    Write-Warning "creating /sdcard/Android/data/$Package/files from adb; on Android 11+ the extension may not be able to read it"
  } else {
    Fail "/sdcard/Android/data/$Package/files does not exist. Install the extension and open it once (it creates the folder), or use -ForceMkdir"
  }
}
if (-not (Invoke-Shell "mkdir -p $dir").Ok) { Fail "cannot create $dir" }

# 3. Push to a temp name, then rename atomically.
$push = Invoke-Adb push $staged "$dir/$name.tmp"
if (-not $push.Ok) { Fail "adb push failed: $($push.Out)" }
if (-not (Invoke-Shell "mv -f $dir/$name.tmp $dir/$name").Ok) { Fail 'rename on device failed' }

# 4. Verify.
$localSize = (Get-Item -LiteralPath $staged).Length
$st = Invoke-Shell "stat -c %s $dir/$name"
if (-not $st.Ok) { Fail "cannot stat $dir/$name" }
if ($st.Out.Trim() -ne "$localSize") { Fail "size mismatch: local $localSize, device $($st.Out.Trim())" }
$localSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $staged).Hash.ToLowerInvariant()
$sha = Invoke-Shell "sha256sum $dir/$name"
if ($sha.Ok) {
  $remoteSha = ($sha.Out.Trim() -split '\s+')[0]
  if ($remoteSha -ne $localSha) { Fail "SHA-256 mismatch: local $localSha, device $remoteSha" }
  Write-Host "Verified ${name}: $localSize bytes, sha256 $localSha"
} else {
  Write-Host "Verified ${name}: $localSize bytes (no sha256sum on device; size only)"
}

# 5. Prune older versions of this route.
if ($Keep -gt 0) {
  $ls = Invoke-Shell "ls $dir"
  $pattern = '^' + [regex]::Escape($routeId) + '\.v([1-9][0-9]*)\.json$'
  $old = $ls.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -match $pattern } |
    Sort-Object { [int]([regex]::Match($_, $pattern).Groups[1].Value) } -Descending |
    Select-Object -Skip $Keep
  foreach ($f in $old) {
    if ((Invoke-Shell "rm -f $dir/$f").Ok) { Write-Host "Removed old $f" }
  }
}

Write-Host "Routes on device (${dir}):"
Write-Host (Invoke-Shell "ls -l $dir").Out
