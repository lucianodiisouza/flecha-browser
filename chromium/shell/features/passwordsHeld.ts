/**
 * Says in the sidebar that the iCloud Passwords extension keeps Flecha from saving and filling
 * without being able to do it itself (passwords.ts): on the first page to sign in to, where it
 * matters, once per run, and never again once dismissed. Settings › Passwords keeps saying it.
 */
import { sendToWindow } from '../hub';
import { incognito } from '../incognito';
import { passwordsView } from '../passwords';
import { signInKind } from './passwordFill';

const KEY = 'passwordsHeldSaid';
let looking = false;

export async function sayPasswordsHeld() {
  // Extensions and this setting are the normal windows' business.
  if (incognito || looking) return;
  looking = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id === undefined || !signInKind(tab.id)) return;
    if ((await chrome.storage.session.get(KEY))[KEY] || (await chrome.storage.local.get(KEY))[KEY]) return;
    if (!(await passwordsView()).iCloudInTheWay) return;
    await chrome.storage.session.set({ [KEY]: true });
    sendToWindow(tab.windowId, 'passwords-held');
  } finally {
    looking = false;
  }
}

export const passwordsHeldDismissed = () => chrome.storage.local.set({ [KEY]: true });
