#!/usr/bin/env bash
# DEVELOPER TOOL: push a route data JSON onto a Karoo over adb (USB debugging on).
# Riders get route data by Wi-Fi download (export-cli.ts --publish-dir + static
# host); this puts the same file in the same folder without a server, for
# development and testing. Contract with the extension: docs/route-delivery.md.
#
#   scripts/sideload.sh out/tour-divide-2027.json [-p <package>] [-s <serial>] [--keep N]
#
#   -p, --package   Extension applicationId (default io.github.dstnc.pietown, or $PIE_TOWN_PACKAGE)
#   -s, --serial    adb device serial, if more than one device is connected
#   --keep N        After a successful push, delete older versions of this route,
#                   keeping the newest N (default 2; 0 = never delete)
#   --force-mkdir   Create the extension's files dir even if it doesn't exist yet
#
# Steps: validate + stage (src/export-cli.ts) → check device and package → push
# to <name>.tmp → mv into place (the extension never sees a partial file) →
# verify size and SHA-256 → optional pruning → list the routes dir.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
prep_dir="$(dirname "$here")"
pkg="${PIE_TOWN_PACKAGE:-io.github.dstnc.pietown}"
serial=""
keep=2
force_mkdir=0
src=""

usage() { sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
die() { echo "Error: $*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    -p|--package) pkg="$2"; shift 2 ;;
    -s|--serial) serial="$2"; shift 2 ;;
    --keep) keep="$2"; shift 2 ;;
    --force-mkdir) force_mkdir=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; exit 2 ;;
    *) [[ -z "$src" ]] || { usage >&2; exit 2; }; src="$1"; shift ;;
  esac
done
[[ -n "$src" ]] || { usage >&2; exit 2; }
[[ "$keep" =~ ^[0-9]+$ ]] || die "--keep must be a whole number"
[[ "$pkg" =~ ^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$ ]] || die "invalid package name: $pkg"

adb_bin="${ADB:-}"
if [[ -z "$adb_bin" ]]; then
  if command -v adb >/dev/null 2>&1; then adb_bin=adb
  elif [[ -n "${ANDROID_HOME:-}" && -x "$ANDROID_HOME/platform-tools/adb" ]]; then adb_bin="$ANDROID_HOME/platform-tools/adb"
  elif [[ -x "$HOME/Library/Android/sdk/platform-tools/adb" ]]; then adb_bin="$HOME/Library/Android/sdk/platform-tools/adb"
  elif [[ -x "$HOME/Android/Sdk/platform-tools/adb" ]]; then adb_bin="$HOME/Android/Sdk/platform-tools/adb"
  else die "adb not found; install Android platform-tools or set ADB=/path/to/adb"
  fi
fi
adb() { if [[ -n "$serial" ]]; then "$adb_bin" -s "$serial" "$@"; else "$adb_bin" "$@"; fi; }
# adb shell drops the remote exit status on old devices; print it and check.
ashell() {
  local out
  out="$(adb shell "$* ; echo \"__rc=\$?\"" | tr -d '\r')"
  local rc="${out##*__rc=}"
  [[ "$rc" =~ ^[0-9]+$ ]] || rc=1
  printf '%s' "${out%__rc=*}"
  return "$rc"
}

# 1. Validate and stage.
staged="$(cd "$prep_dir" && node --experimental-strip-types --no-warnings src/export-cli.ts "$(cd "$(dirname "$src")" && pwd)/$(basename "$src")" | tail -n 1)" \
  || die "route data failed validation (see above)"
[[ "$staged" = /* ]] || staged="$prep_dir/$staged"
name="$(basename "$staged")"
route_id="${name%.v*.json}"
dir="/sdcard/Android/data/$pkg/files/routes"

# 2. Device and package.
state="$(adb get-state 2>&1 || true)"
[[ "$state" == device ]] || die "no single authorized adb device ($state). Enable USB debugging, accept the prompt on the Karoo, or pass -s <serial> (see: $adb_bin devices)"
model="$(ashell getprop ro.product.model || true)"; sdk="$(ashell getprop ro.build.version.sdk || true)"
echo "Device: ${model:-?} (Android API ${sdk:-?})"
ashell pm path "$pkg" >/dev/null || echo "warning: package $pkg is not installed; the file is useless until it is" >&2
if ! ashell "test -d /sdcard/Android/data/$pkg/files" >/dev/null; then
  if [[ "$force_mkdir" -eq 1 ]]; then
    echo "warning: creating /sdcard/Android/data/$pkg/files from adb; on Android 11+ the extension may not be able to read it" >&2
  else
    die "/sdcard/Android/data/$pkg/files does not exist. Install the extension and open it once (it creates the folder), or use --force-mkdir"
  fi
fi
ashell "mkdir -p $dir" >/dev/null || die "cannot create $dir"

# 3. Push to a temp name, then rename atomically.
adb push "$staged" "$dir/$name.tmp" >/dev/null || die "adb push failed"
ashell "mv -f $dir/$name.tmp $dir/$name" >/dev/null || die "rename on device failed"

# 4. Verify.
local_size="$(wc -c < "$staged" | tr -d ' ')"
remote_size="$(ashell "stat -c %s $dir/$name" | tr -d '[:space:]')" || die "cannot stat $dir/$name"
[[ "$remote_size" == "$local_size" ]] || die "size mismatch: local $local_size, device $remote_size"
if command -v sha256sum >/dev/null 2>&1; then local_sha="$(sha256sum "$staged" | cut -d' ' -f1)"
else local_sha="$(shasum -a 256 "$staged" | cut -d' ' -f1)"; fi
if remote_sha="$(ashell "sha256sum $dir/$name" 2>/dev/null)"; then
  remote_sha="${remote_sha%% *}"
  [[ "$remote_sha" == "$local_sha" ]] || die "SHA-256 mismatch: local $local_sha, device $remote_sha"
  echo "Verified $name: $local_size bytes, sha256 $local_sha"
else
  echo "Verified $name: $local_size bytes (no sha256sum on device; size only)"
fi

# 5. Prune older versions of this route.
if [[ "$keep" -gt 0 ]]; then
  ashell "ls $dir" | tr -d '\r' | grep -E "^${route_id}\.v[1-9][0-9]*\.json$" \
    | sed -E 's/^.*\.v([0-9]+)\.json$/\1 &/' | sort -rn | awk -v k="$keep" 'NR > k { print $2 }' \
    | { while read -r old; do ashell "rm -f $dir/$old" >/dev/null && echo "Removed old $old"; done; } || true
fi

echo "Routes on device ($dir):"
ashell "ls -l $dir"
