#!/bin/bash
# Fetches WinSparkle, Flecha's auto-updater on Windows, from its official GitHub release, checks
# it against the pinned SHA-256 and unpacks it. Prints the folder it is in. Safe to run again:
# a folder already unpacked and checked is reused.
#
#   chromium/scripts/fetch-winsparkle.sh
#
# build-release-windows.sh puts x64/Release/WinSparkle.dll next to chrome.dll (patch 0073).
#
# To move to a newer one: take the .zip of its release at
# https://github.com/vslavik/winsparkle/releases, and update the version and the SHA-256 GitHub
# lists for that asset, below.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=env.sh
. "$here/scripts/env.sh"

version="0.9.4"
url="https://github.com/vslavik/winsparkle/releases/download/v$version/WinSparkle-$version.zip"
sha256="6037df37fc263bd1650a1c4949681a9d40ffe991d01f35892a406cb5d103c976"

vendor="$FLECHA_DISK/vendor"
dir="$vendor/WinSparkle-$version"
stamp="$dir/.flecha-sha256"
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$sha256" ] && [ -f "$dir/x64/Release/WinSparkle.dll" ]; then
  echo "$dir"
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
archive="$work/WinSparkle-$version.zip"
echo "fetching $url" >&2
curl --fail --location --silent --show-error --proto '=https' -o "$archive" "$url"
got="$(sha256sum "$archive" | cut -d' ' -f1)"
if [ "$got" != "$sha256" ]; then
  echo "error: $archive has SHA-256 $got, expected $sha256" >&2
  exit 1
fi

# A fresh folder: nothing from an older or partial unpack is mixed in.
rm -rf "$dir"
mkdir -p "$vendor"
# Not into $vendor: the archive has a __MACOSX folder too.
unzip -q "$archive" -d "$work"
mv "$work/WinSparkle-$version" "$dir"
if [ ! -f "$dir/x64/Release/WinSparkle.dll" ]; then
  echo "error: $dir has no x64/Release/WinSparkle.dll; did the archive change shape?" >&2
  exit 1
fi
echo "$sha256" >"$stamp"
echo "$dir"
