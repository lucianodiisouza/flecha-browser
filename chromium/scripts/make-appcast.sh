#!/bin/bash
# Makes the Sparkle update feed for a release: given the notarized dmg from
#   FLECHA_SIGN_IDENTITY=... FLECHA_NOTARY_PROFILE=... chromium/scripts/package-release.sh --dmg
# it fills a folder to publish on flecha.dev as it is: the dmg and appcast.xml, the feed the
# app reads (SUFeedURL https://flecha.dev/appcast.xml, patch 0053), with the dmg's EdDSA
# signature, made by Sparkle's generate_appcast with the private key in the login Keychain
# (the one generate_keys -p shows the public half of, the app's SUPublicEDKey).
#
#   chromium/scripts/make-appcast.sh <Flecha-<version>.dmg> [<folder>]
#   FLECHA_ARCH=windows-x64 chromium/scripts/make-appcast.sh <Flecha-<version>-windows-x64.exe> [<folder>]
#
# The second one takes the installer build-release-windows.sh made, copied to this Mac, where
# the key is: the feed for WinSparkle (patch 0073) is the same kind of file, signed with the
# same key, but generate_appcast doesn't take an .exe, so windows-appcast.py writes it. Its
# release notes are HTML only, Flecha-<version>.html in <folder>.
#
# The folder ($FLECHA_RELEASE_DIR/appcast by default, next to the dmg) keeps the dmgs of
# earlier releases, for generate_appcast to make delta updates from. The feed lists only
# the newest release: dl.flecha.dev holds only that one, and every release stays on GitHub. Release notes go next to a dmg, with its name and .html or
# .md (Flecha-0.2.0.md), embedded in the feed (flecha.dev serves no notes files). The dmgs are published at $FLECHA_DOWNLOAD_URL_PREFIX
# (https://dl.flecha.dev/ by default, the flecha-releases R2 bucket), and the feed at
# https://flecha.dev/appcast.xml, which the site rewrites to dl.flecha.dev. Nothing is
# uploaded here: publish-release.sh does that.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=env.sh
. "$here/scripts/env.sh"

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "usage: $0 <Flecha-<version>.dmg> [<folder>]" >&2
  exit 1
fi
dmg="$1"
if [ ! -f "$dmg" ]; then
  echo "error: no $dmg" >&2
  exit 1
fi
release="${FLECHA_RELEASE_DIR:-$release_out/flecha-release}"
folder="${2:-$release/appcast}"
prefix="${FLECHA_DOWNLOAD_URL_PREFIX:-https://dl.flecha.dev/}"
sparkle="$("$here/scripts/fetch-sparkle.sh")"

if [ "$release_ext" = exe ]; then
  mkdir -p "$folder"
  cp -f "$dmg" "$folder/"
  signature="$("$sparkle/bin/sign_update" "$folder/$(basename "$dmg")")"
  python3 "$here/scripts/windows-appcast.py" "$folder/$(basename "$dmg")" \
    --signature "$signature" --prefix "$prefix" --out "$folder/$release_feed"
  echo "Made $folder/$release_feed. To publish it and the installer to $prefix:"
  echo "  FLECHA_ARCH=$FLECHA_ARCH chromium/scripts/publish-release.sh $dmg"
  exit 0
fi

# Sparkle installs what it downloads only if Gatekeeper would open it: a Developer ID
# signed, notarized and stapled dmg.
echo "== check $dmg"
codesign --verify --strict "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature "$dmg"

mkdir -p "$folder"
cp -f "$dmg" "$folder/"

echo "== generate_appcast $folder"
"$sparkle/bin/generate_appcast" \
  --download-url-prefix "$prefix" \
  --maximum-versions 1 \
  --embed-release-notes \
  -o "$folder/$release_feed" \
  --link "https://flecha.dev" \
  "$folder"

feed="$folder/$release_feed"
if [ ! -f "$feed" ] || ! grep -q 'sparkle:edSignature' "$feed"; then
  echo "error: $feed is missing or has no EdDSA signature" >&2
  exit 1
fi

# generate_appcast names a delta after its two builds alone, and both CPUs share a build
# number and the one bucket, so an x64 delta would overwrite the arm64 one of the same name.
if [ -n "$release_suffix" ]; then
  for key in $(grep -o "url=\"${prefix}[^\"]*\.delta\"" "$feed" | sed -e "s|^url=\"$prefix||" -e 's|"$||'); do
    renamed="${key%.delta}$release_suffix.delta"
    mv -f "$folder/$key" "$folder/$renamed"
    sed -i '' "s|$prefix$key|$prefix$renamed|" "$feed"
  done
fi
echo "== $(basename "$dmg"): $("$sparkle/bin/sign_update" "$folder/$(basename "$dmg")")"
cat <<EOF

Made $feed. To publish it and the dmg to $prefix:
  chromium/scripts/publish-release.sh $dmg
EOF
