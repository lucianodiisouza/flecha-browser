/**
 * Settings › Passwords: Chromium's own password manager and autofill, which Flecha keeps, and
 * Apple Passwords, which fills what's saved on the Mac and iPhone: macOS's AutoFill menu, or the
 * iCloud Passwords extension where it can connect.
 * The switches are Chromium's settings (chrome.privacy.services), so they're read back each time.
 */
import type { AutofillSetting, PasswordsView } from '../shared/types';
import { IS_MAC } from './lib/shortcuts.ts';

/**
 * The iCloud Passwords extension in the Chrome Web Store. Patch 0068 finds its helper, but on macOS
 * that helper has a launch constraint: it only runs for the browsers on Apple's list (by bundle id
 * and team) and those signed with com.apple.developer.web-browser.public-key-credential. Flecha is
 * neither yet, so macOS stops the helper ("Launch Constraint Violation") and the extension can't
 * connect. There the pane points to macOS's own AutoFill menu; once Flecha has the entitlement, offer
 * the extension again.
 *
 * Installed all the same (someone's Chrome has it, or the Web Store said yes), it does harm: as it
 * starts, before it knows whether it can connect, it turns off Chromium's saving of passwords and
 * its filling of addresses and cards, to do that itself. Then nothing does. So Flecha says it, and
 * offers to turn the extension off, which gives the switches back.
 */
export const ICLOUD_PASSWORDS = 'pejdijmoenmkgeppbflobdenhhabjlaj';
export const ICLOUD_PASSWORDS_PAGE = `https://chromewebstore.google.com/detail/${ICLOUD_PASSWORDS}`;

/** Chromium's password manager: saved passwords and passkeys, and its CSV import (under Settings). */
export const PASSWORD_PAGES = {
  passwords: 'chrome://password-manager/passwords',
  import: 'chrome://password-manager/settings',
} as const;
/** Bitwarden in the Chrome Web Store: open source, free, and the same in Chrome. */
export const PASSWORD_MANAGER_PAGE = 'https://chromewebstore.google.com/detail/nngceckbapebfimnlniiiahkandclblb';

export type PasswordPage = keyof typeof PASSWORD_PAGES;

type PrivacySetting = chrome.types.ChromeSetting<boolean>;

function setting(key: AutofillSetting): PrivacySetting | undefined {
  const services = chrome.privacy?.services;
  if (!services) return undefined;
  if (key === 'passwordSaving') return services.passwordSavingEnabled;
  if (key === 'addresses') return services.autofillAddressEnabled;
  if (key === 'cards') return services.autofillCreditCardEnabled;
  return undefined;
}

export const AUTOFILL_SETTINGS: AutofillSetting[] = ['passwordSaving', 'addresses', 'cards'];

/** A setting a policy or another extension holds can't be changed from here. */
const canChange = (level: string | undefined) => level === 'controllable_by_this_extension' || level === 'controlled_by_this_extension';

async function read(key: AutofillSetting): Promise<{ value?: boolean; locked: boolean }> {
  const s = setting(key);
  if (!s) return { locked: true };
  try {
    const details = await s.get({});
    return { value: !!details.value, locked: !canChange(details.levelOfControl) };
  } catch {
    return { locked: true };
  }
}

async function installed(id: string): Promise<boolean> {
  try {
    const ext = await chrome.management.get(id);
    return !!ext?.enabled;
  } catch {
    return false;
  }
}

export async function passwordsView(onMac = IS_MAC): Promise<PasswordsView> {
  const view: PasswordsView = { locked: [], iCloudPasswords: await installed(ICLOUD_PASSWORDS), iCloudInTheWay: false };
  for (const key of AUTOFILL_SETTINGS) {
    const { value, locked } = await read(key);
    view[key] = value;
    if (locked) view.locked.push(key);
  }
  // Which extension holds a switch, Chromium doesn't say. This one turns all of them off.
  view.iCloudInTheWay = onMac && view.iCloudPasswords && AUTOFILL_SETTINGS.every((key) => view.locked.includes(key) && view[key] === false);
  return view;
}

/** False when it's still on: a policy can keep an extension where it is. */
export async function turnOffICloudPasswords(): Promise<boolean> {
  await chrome.management.setEnabled(ICLOUD_PASSWORDS, false).catch(() => undefined);
  return !(await installed(ICLOUD_PASSWORDS));
}

export async function setAutofill(key: AutofillSetting, on: boolean): Promise<PasswordsView> {
  if (AUTOFILL_SETTINGS.includes(key)) await setting(key)?.set({ value: !!on });
  return passwordsView();
}
