/**
 * Filling passwords from Flecha's own buttons. The passwords stay in Chromium's password manager,
 * which no extension can read (chrome.passwordsPrivate is its own page's), so nothing here ever
 * holds a saved one: the shell clicks the field, which makes Chromium open its list of accounts
 * there, and you choose (Chromium keeps an extension's keys out of that list). A suggested password is made here
 * (lib/strongPassword.ts) and typed in the page, where Chromium offers to save it as usual.
 *
 * Which pages have such fields comes from the content script signInFields.ts, by tab and frame.
 */
import { flashIn } from '../hub';
import { incognito, sessionKey } from '../incognito';
import { passwordSite } from '../lib/signInForms';
import { strongPassword, type PasswordRules } from '../lib/strongPassword';
import { hold, release, send } from './debuggee';

type Fields = { fill: boolean; newPassword: boolean };

const SESSION_KEY = sessionKey('signInFields');
const HOLDER = 'passwords';
/** By Chromium tab id, then frame; kept in session storage so a background that slept still knows. */
const pages = new Map<number, Record<number, Fields>>();
const loaded = chrome.storage.session.get(SESSION_KEY).then((saved) => {
  for (const [id, frames] of Object.entries((saved[SESSION_KEY] as Record<string, Record<number, Fields>> | undefined) ?? {})) {
    if (!pages.has(Number(id))) pages.set(Number(id), frames);
  }
});

let onChange: () => void = () => {};
function changed() {
  void chrome.storage.session.set({ [SESSION_KEY]: Object.fromEntries(pages) });
  onChange();
}

// Listeners go on as the background starts, so the message that woke it isn't lost.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.flecha !== 'sign-in-fields' || sender.tab?.id === undefined || sender.frameId === undefined) return;
  const { id } = sender.tab;
  const { frameId } = sender;
  const fields: Fields = { fill: !!message.fill, newPassword: !!message.newPassword };
  void loaded.then(() => {
    pages.set(id, { ...pages.get(id), [frameId]: fields });
    changed();
  });
});
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
  void loaded.then(() => {
    const frames = pages.get(tabId);
    if (!frames || (frameId !== 0 && !frames[frameId])) return;
    if (frameId === 0) pages.delete(tabId);
    else delete frames[frameId];
    changed();
  });
});
chrome.tabs.onRemoved.addListener((tabId) => void loaded.then(() => pages.delete(tabId) && changed()));

export function watchSignInFields(fn: () => void) {
  onChange = fn;
}

/** What a tab's page can take, any of its frames counted. */
export function signInKind(tabId: number | undefined): 'fill' | 'new' | undefined {
  const frames = Object.values((tabId !== undefined && pages.get(tabId)) || {});
  return frames.some((f) => f.fill) ? 'fill' : frames.some((f) => f.newPassword) ? 'new' : undefined;
}

/** By Flecha tab id, for UiState.signIn (only tabs that have such fields). */
export function signInKinds(flechaIdFor: (chromeTabId: number) => string | undefined): Record<string, 'fill' | 'new'> {
  const out: Record<string, 'fill' | 'new'> = {};
  for (const tabId of pages.keys()) {
    const id = flechaIdFor(tabId);
    const kind = signInKind(tabId);
    if (id && kind) out[id] = kind;
  }
  return out;
}

/** The page's own frame first, then the frames in it, those known to have such a field first. */
async function framesOf(tabId: number, want: keyof Fields, first?: number): Promise<number[]> {
  await loaded;
  const known = Object.entries(pages.get(tabId) ?? {}).filter(([, f]) => f[want]).map(([id]) => Number(id));
  return [...new Set([...(first === undefined ? [] : [first]), ...known.sort((a, b) => a - b), 0])];
}

type Focused = { ok: boolean; count: number; point?: { x: number; y: number }; empty: boolean; rules?: PasswordRules };
const ask = <T>(tabId: number, frameId: number, message: object) => chrome.tabs.sendMessage(tabId, message, { frameId }).then((r) => r as T | undefined, () => undefined);

/** Puts the cursor in the page's field, and says in which frame. The sidebar has the keys after a click on it. */
async function focusField(tab: chrome.tabs.Tab, field: 'fill' | 'new', frame?: number) {
  await chrome.flechaPrivate?.focus?.('page', tab.windowId).catch(() => undefined);
  for (const frameId of await framesOf(tab.id!, field === 'new' ? 'newPassword' : 'fill', frame)) {
    const focused = await ask<Focused>(tab.id!, frameId, { flecha: 'sign-in-focus', field });
    if (focused?.ok) return { ...focused, frameId };
  }
  return undefined;
}

/** A click opens the whole list; in a frame, Down does, or on a filled field just the account that is in it. */
async function openList(tabId: number, point?: { x: number; y: number }) {
  if (point) {
    for (const type of ['mousePressed', 'mouseReleased']) await send(tabId, 'Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    return;
  }
  const key = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 };
  for (const type of ['rawKeyDown', 'keyUp']) await send(tabId, 'Input.dispatchKeyEvent', { type, ...key });
}

/** Opens Chromium's list of this site's accounts, on its field. */
export async function fillPassword(tabId: number | undefined, frame?: number) {
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined;
  const site = passwordSite(tab?.url);
  if (!tab?.id || !site) return;
  const at = await focusField(tab, 'fill', frame);
  if (!at) return flashIn(tab.windowId, 'No password field here');
  if (!(await hold(tab.id, HOLDER))) return;
  try {
    await openList(tab.id, at.point);
    // Only Chromium knows if there was anything to list, so this asks; in incognito it never fills by itself.
    if (at.empty && !incognito) flashIn(tab.windowId, 'Nothing listed? None saved yet');
  } finally {
    await release(tab.id, HOLDER);
  }
}

/** Types a new strong password in the page's new password fields. */
export async function suggestPassword(tabId: number | undefined, frame?: number) {
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined;
  if (!tab?.id || !passwordSite(tab.url)) return;
  const at = await focusField(tab, 'new', frame);
  if (!at) return flashIn(tab.windowId, 'No new password field here');
  if (!(await hold(tab.id, HOLDER))) return;
  try {
    const text = strongPassword(at.rules);
    for (let index = 0; index < at.count; index++) {
      const field = index ? await ask<Focused>(tab.id, at.frameId, { flecha: 'sign-in-focus', field: 'new', index }) : at;
      // Never into whatever else has the cursor.
      if (!field?.ok) break;
      await send(tab.id, 'Input.insertText', { text });
    }
    flashIn(tab.windowId, 'Strong password filled');
  } finally {
    await release(tab.id, HOLDER);
  }
}

/** Chromium's password manager, searched for this site. */
export function sitePasswordsPage(url: string | undefined): string {
  const site = passwordSite(url);
  return `chrome://password-manager/passwords${site ? `?q=${encodeURIComponent(site)}` : ''}`;
}
