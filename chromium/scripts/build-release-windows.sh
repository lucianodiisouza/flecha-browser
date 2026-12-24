#!/bin/bash
# Builds the Windows release and its installer, from Git Bash:
#
#   chromium/scripts/build-release-windows.sh [autoninja arguments...]
#
# The installer is Chromium's own (mini_installer): it installs for the current user, without
# administrator rights, into %LOCALAPPDATA%\Flecha Browser\Application, with the shortcuts and
# an entry in Settings > Apps, and running a newer one updates Flecha in place, even while it
# is open. As build-release.sh does on a Mac, each step is safe to run again, and after a stop
# the same command carries on where the build was:
#   1. builds the shell and the native messaging host (needs `npm ci` at the repo root once);
#   2. puts branding and patches on the checkout with apply.sh, unless this same patch set is
#      already there (FLECHA_REAPPLY=1 applies anyway);
#   3. stages what goes next to chrome.dll at //flecha/windows (patch 0072): the shell in
#      resources/flecha-shell, and the host, with its own Node, in resources/native-host, where
#      Flecha looks for both, and WinSparkle.dll, the auto-updater (fetch-winsparkle.sh);
#   4. writes out/Release-windows-x64/args.gn from chromium/build/release.gn, without its Mac
#      lines, with the update feed, the same public key and Flecha's version (patch 0073).
#      FLECHA_OFFICIAL=1 adds is_official_build = true;
#   5. builds mini_installer and copies it to
#      out/Release-windows-x64/flecha-release/Flecha-<version>-windows-x64.exe.
# Then, on the Mac with the release key, make-appcast.sh and publish-release.sh sign and
# publish it, with FLECHA_ARCH=windows-x64.
#
# The version folders and the updates go by Chromium's version, and several Flecha releases
# share a Chromium: the installer takes two builds with one version for a repair, which can't
# replace files in use. So the last number of chrome/VERSION is Flecha's build counter during
# the build (160.0.8195.612), and goes back to Chromium's afterwards.
#
# Node is $FLECHA_NODE or the node on PATH: a 22.5+ node.exe for x64. Its LICENSE goes along.
# Nothing is signed: SmartScreen warns about the installer until it is.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=env.sh
. "$here/scripts/env.sh"
root="$(cd "$here/.." && pwd)"
if [ "$flecha_os" != windows ]; then
  echo "error: this builds the Windows release; on a Mac use build-release.sh" >&2
  exit 1
fi
if [ "$FLECHA_ARCH" != windows-x64 ]; then
  # Another CPU's feed would offer this app a Mac release.
  echo "error: FLECHA_ARCH must be windows-x64 here, not $FLECHA_ARCH" >&2
  exit 1
fi
out="$release_out"
release="${FLECHA_RELEASE_DIR:-$out/flecha-release}"

step() { printf '\n== %s\n' "$*"; }

step "shell and native host"
if [ ! -d "$root/node_modules/esbuild" ]; then
  echo "error: no node_modules in $root; run npm ci there first" >&2
  exit 1
fi
node="${FLECHA_NODE:-$(command -v node || true)}"
if [ -z "$node" ] || ! "$node" -e 'require("node:sqlite"); process.exit(process.arch === "x64" ? 0 : 1)' 2>/dev/null; then
  echo "error: set FLECHA_NODE to a node.exe for x64, 22.5 or newer (got: ${node:-none on PATH})" >&2
  exit 1
fi
(cd "$root" && node chromium/shell/build.mjs && node chromium/native-host/build.mjs)
for list in easylist easyprivacy; do
  rules="$here/shell/dist/rules/$list.json"
  if [ ! -f "$rules" ] || [ "$(wc -c <"$rules")" -lt 10000 ]; then
    # Nobody using the release would be told that it blocks nothing.
    echo "error: the ad blocker's $list rules look empty (no network for build-adblock.mjs?)" >&2
    exit 1
  fi
done

step "patches"
mkdir -p "$out" "$release"
stamp="$out/flecha-applied.sha256"
want="$(cat "$here"/patches/*.patch "$here/branding/BRANDING" "$here"/branding/win/* \
  "$here"/branding/logo/*.png | sha256sum | cut -d' ' -f1)"
last="$(ls "$here"/patches/*.patch | tail -n 1)"
if [ "${FLECHA_REAPPLY:-0}" != 1 ] && [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ] &&
  (cd "$src" && git apply --reverse --check "$last" 2>/dev/null); then
  echo "already applied (FLECHA_REAPPLY=1 to apply again)"
else
  rm -f "$stamp"
  "$here/scripts/apply.sh"
  echo "$want" >"$stamp"
fi

step "stage //flecha/windows"
staged="$src/flecha/windows"
fresh="$src/flecha/windows.new"
host="$fresh/resources/native-host"
rm -rf "$fresh"
mkdir -p "$host"
cp -R "$here/shell/dist" "$fresh/resources/flecha-shell"
cp "$here/native-host/dist/flecha-host.cjs" "$here/native-host/dist/THIRD-PARTY-LICENSES.txt" "$host/"
cp "$node" "$host/flecha-node.exe"
printf '@"%%~dp0flecha-node.exe" "%%~dp0flecha-host.cjs" %%*\r\n' >"$host/flecha-host.cmd"
# A path relative to the manifest, which Chromium takes on Windows only (launch_context.cc).
cat >"$host/dev.oprimo.flecha.host.json" <<'EOF'
{
  "name": "dev.oprimo.flecha.host",
  "description": "Flecha: imports from other browsers and the agent bridge",
  "path": "flecha-host.cmd",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://abdiaepfgbbhdjaecjipmaailijaaide/"]
}
EOF
if [ -f "$(dirname "$node")/LICENSE" ]; then
  cp "$(dirname "$node")/LICENSE" "$host/NODE-LICENSE"
else
  echo "warning: found no LICENSE next to $node; use the node.exe of Node's zip, which has it" >&2
fi
winsparkle="$("$here/scripts/fetch-winsparkle.sh")"
cp "$winsparkle/x64/Release/WinSparkle.dll" "$fresh/"
cp "$winsparkle/COPYING" "$fresh/resources/WinSparkle-LICENSE"
if diff -rq "$fresh" "$staged" >/dev/null 2>&1; then
  rm -rf "$fresh"
  echo "unchanged"
else
  rm -rf "$staged"
  mv "$fresh" "$staged"
  echo "staged $staged"
fi

step "$(basename "$out")/args.gn"
flecha_version="$(cd "$root" && node -p 'require("./package.json").version')"
public_key="$(sed -n 's/^flecha_sparkle_public_key = "\(.*\)"$/\1/p' "$here/build/release.gn")"
args="$(grep -Ev '^(target_cpu|flecha_shell_dir|flecha_sparkle_[a-z_]+) = ' "$here/build/release.gn")
target_cpu = \"x64\"
flecha_version_dir_files = \"//flecha/windows\"
flecha_winsparkle_feed_url = \"https://flecha.dev/$release_feed\"
flecha_winsparkle_public_key = \"$public_key\"
flecha_winsparkle_app_version = \"$flecha_version\"
fast_archive_compression = false"
if [ "${FLECHA_OFFICIAL:-0}" = 1 ]; then
  args="$args
is_official_build = true"
fi
if [ -f "$out/args.gn" ] && [ "$(cat "$out/args.gn")" = "$args" ]; then
  echo "unchanged"
else
  printf '%s\n' "$args" >"$out/args.gn"
  echo "wrote $out/args.gn"
fi

step "version"
build_number="${FLECHA_BUILD_NUMBER:-$(git -C "$root" rev-list --count HEAD)}"
if ! [[ "$build_number" =~ ^[0-9]+$ ]] || [ "$build_number" -gt 65535 ]; then
  echo "error: a Windows version's numbers go up to 65535, not $build_number" >&2
  exit 1
fi
cd "$src"
# From git, not the file: a build that was killed may have left the counter there.
trap 'git -C "$src" checkout -q -- chrome/VERSION' EXIT
git show HEAD:chrome/VERSION | sed "s/^PATCH=.*/PATCH=$build_number/" >"$out/VERSION"
cmp -s "$out/VERSION" chrome/VERSION || cp "$out/VERSION" chrome/VERSION
echo "Flecha $flecha_version, $(cut -d= -f2 chrome/VERSION | paste -sd.)"

if [ ! -f "$out/build.ninja" ]; then
  step "gn gen $out"
  gn gen "out/$(basename "$out")"
fi

step "autoninja -C $out mini_installer"
autoninja -C "out/$(basename "$out")" mini_installer "$@"

installer="$release/Flecha-$flecha_version$release_suffix.exe"
cp "$out/mini_installer.exe" "$installer"
printf '\nMade %s\n' "$installer"
