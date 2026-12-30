#!/usr/bin/env python3
"""Adds what a Developer ID provisioning profile grants to the app's entitlements.

    profile-entitlements.py <profile> <entitlements.plist> <BRANDING> <out.plist>

Apple keeps a few entitlements to itself: an app signed with one only opens with a profile, in
the app, that grants it. Two of them give Flecha passkeys on the Mac itself, with Touch ID:

  com.apple.developer.web-browser.public-key-credential   the passkeys in iCloud Keychain, and
      Apple's helper for the iCloud Passwords extension. Apple reviews each request for it.
      Chromium looks for it as it runs, so a build signed without it only needs signing again.
  keychain-access-groups   the passkeys Chromium keeps itself. It makes the group's name from
      BRANDING's MAC_TEAM_ID as it is built, so it is left out while that is empty.

Writes <entitlements.plist> with those the profile grants, and says which. Stops when the profile
isn't one for this app: macOS would refuse to open it, and codesign says nothing.
package-release.sh runs it when FLECHA_PROVISIONING_PROFILE is set.
"""
import datetime
import plistlib
import subprocess
import sys

BROWSER = 'com.apple.developer.web-browser.public-key-credential'
APP_ID = 'com.apple.application-identifier'
TEAM = 'com.apple.developer.team-identifier'
GROUPS = 'keychain-access-groups'


def branding(path):
    with open(path, encoding='utf-8') as f:
        return dict(line.rstrip('\n').split('=', 1) for line in f if '=' in line)


def grants(pattern, name):
    """Whether a profile's value, which may end in *, covers a name."""
    return name.startswith(pattern[:-1]) if pattern.endswith('*') else name == pattern


def add(profile, base, brand, now):
    bundle, built_for = brand['MAC_BUNDLE_ID'], brand.get('MAC_TEAM_ID', '')
    granted = profile.get('Entitlements', {})
    team = granted.get(TEAM) or (profile.get('TeamIdentifier') or [''])[0]
    app_id = f'{team}.{bundle}'
    # plistlib gives dates in UTC, without a time zone.
    if profile.get('ExpirationDate') and profile['ExpirationDate'] <= now:
        raise ValueError(f"the profile expired on {profile['ExpirationDate']:%Y-%m-%d}")
    if not profile.get('ProvisionsAllDevices'):
        raise ValueError('not a Developer ID profile: the app would only open on the Macs it lists')
    if not team or not grants(granted.get(APP_ID, ''), app_id):
        raise ValueError(f'the profile is for {granted.get(APP_ID) or "no app"}, not {app_id}')
    if built_for and built_for != team:
        raise ValueError(f'BRANDING says team {built_for}, the profile is for {team}')

    out = {**base, APP_ID: app_id, TEAM: team}
    notes = []
    if granted.get(BROWSER):
        out[BROWSER] = True
        notes.append('iCloud passkeys and the iCloud Passwords extension: granted')
    else:
        notes.append(f'iCloud passkeys and the iCloud Passwords extension: not granted ({BROWSER})')
    group = f'{app_id}.webauthn'
    if not any(grants(pattern, group) for pattern in granted.get(GROUPS, [])):
        notes.append(f"Chromium's own passkeys: not granted ({GROUPS})")
    elif not built_for:
        notes.append(f"Chromium's own passkeys: set MAC_TEAM_ID={team} in BRANDING and build again")
    else:
        # The first group is where new items go: the app's own, as without the entitlement.
        out[GROUPS] = [app_id, group]
        notes.append("Chromium's own passkeys: granted")
    return out, notes


def main(profile_path, base_path, brand_path, out_path):
    decoded = subprocess.run(['security', 'cms', '-D', '-i', profile_path], capture_output=True)
    if decoded.returncode or not decoded.stdout:
        raise ValueError(f'{profile_path} is not a provisioning profile')
    with open(base_path, 'rb') as f:
        base = plistlib.load(f)
    now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    out, notes = add(plistlib.loads(decoded.stdout), base, branding(brand_path), now)
    with open(out_path, 'wb') as f:
        plistlib.dump(out, f)
    print(*notes, sep='\n')


if __name__ == '__main__':
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    try:
        main(*sys.argv[1:])
    except (ValueError, plistlib.InvalidFileException) as err:
        sys.exit(f'error: {err}')
