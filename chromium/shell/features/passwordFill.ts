/**
 * Filling passwords from Flecha's own buttons. The passwords stay in Chromium's password manager,
 * which no extension can read (chrome.passwordsPrivate is its own page's), so nothing here ever
 * holds a saved one: the shell clicks the field, which makes Chromium open its list of accounts
 * there, and you choose (Chromium keeps an extension's keys out of that list). A suggested password is made here
 * (lib/strongPassword.ts) and typed in the page, where Chromium offers to save it as usual.
 * A one-time code comes from what you copied (pasteCode.ts).
 *
 * Which pages have such fields comes from the content script signInFields.ts, by tab and frame.
 * Chromium's list knows which site each frame is, so it opens in any of them. What Flecha types
 * itself, and the field macOS fills, has no such check: those stay in the page's own frames, or an
 * ad with a field for it would get your code. Only a right-click in a frame picks another site's.
 */
import type { SignInKind } from '../../shared/types';
import { broadcast, flashIn, sendToWindow } from '../hub';
import { incognito, sessionKey } from '../incognito';
import { IS_MAC } from '../lib/shortcuts';
import { ownFrame, passwordSite } from '../lib/signInForms';
import { strongPassword, type PasswordRules } from '../lib/strongPassword';
import { hold, release, send } from './debuggee';

type Fields = { fill: boolean; newPassword: boolean; code: boolean };
/** `own`: of the page's own origin. `documentId`: so that what is asked of a frame never reaches the next page in it. */
type Frame = Fields & { own: boolean; documentId?: string };

const SESSION_KEY = sessionKey('signInFields');
const HOLDER = 'passwords';
/** By Chromium tab id, then frame; kept in session storage so a background that slept still knows. */
const pages = new Map<number, Record<number, Frame>>();
const loaded = chrome.storage.session.get(SESSION_KEY).then((saved) => {
  for (const [id, frames] of Object.entries((saved[SESSION_KEY] as Record<string, Record<number, Frame>> | undefined) ?? {})) {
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
  if (message?.flecha !== 'sign-in-fields') return;
  const fields: Fields = { fill: !!message.fill, newPassword: !!message.newPassword, code: !!message.code };
  // A page in a Peek, which isn't a tab: Chromium's password manager only works in those, so the
  // Peek's toolbar offers one when there is a form. A frame in the page has an address of its own.
  if (!sender.tab) return broadcast('peek:signIn', message.framed ? undefined : sender.url, kindOf([{ ...fields, code: false }]));
  const { id } = sender.tab;
  const { frameId, documentId } = sender;
  if (id === undefined || frameId === undefined) return;
  const own = ownFrame(frameId, sender.origin, sender.tab.url);
  void loaded.then(() => {
    pages.set(id, { ...pages.get(id), [frameId]: { ...fields, own, documentId } });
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

const framesIn = (tabId: number | undefined): Frame[] => Object.values((tabId !== undefined && pages.get(tabId)) || {});
const kindOf = (frames: Fields[]): SignInKind | undefined =>
  frames.some((f) => f.fill) ? 'fill' : frames.some((f) => f.newPassword) ? 'new' : frames.some((f) => f.code) ? 'code' : undefined;

/** What the key does on a tab's page: another site's frame only counts for Chromium's own list. */
export const signInKind = (tabId: number | undefined) =>
  kindOf(framesIn(tabId).map((f) => (f.own ? f : { fill: f.fill, newPassword: false, code: false })));
/** What a right-click may find, in any frame. */
export const signInKindAnywhere = (tabId: number | undefined) => kindOf(framesIn(tabId));

/** For UiState.signIn: only pages that have such fields. A Flechinha's page is no tab of Flecha's. */
export function signInKinds(flechaIdFor: (chromeTabId: number) => string | undefined): Record<string, SignInKind> {
  const out: Record<string, SignInKind> = {};
  for (const tabId of pages.keys()) {
    const kind = signInKind(tabId);
    if (kind) out[flechaIdFor(tabId) ?? String(tabId)] = kind;
  }
  return out;
}

/**
 * A Peek became a tab. Chromium looks for a page's forms as it loads, and this one loaded where
 * it doesn't look: the page loads again, unless that would lose what was typed in it.
 */
export async function peekPromoted(windowId: number | undefined) {
  const [tab] = await chrome.tabs.query({ active: true, ...(windowId === undefined ? { lastFocusedWindow: true } : { windowId }) });
  if (tab?.id === undefined || !passwordSite(tab.url)) return;
  // Chromium has no list of its frames either; the one with the form answers.
  const form = (await chrome.tabs.sendMessage(tab.id, { flecha: 'sign-in-again' }).catch(() => undefined)) as { typed: boolean } | undefined;
  if (form?.typed) return flashIn(tab.windowId, 'Reload the page to fill passwords');
  if (form) await chrome.tabs.reload(tab.id);
}

/** The frame of the right-click first, then those known to have such a field, then the page itself. */
async function framesOf(tabId: number, want: keyof Fields, first: number | undefined, anySite: boolean): Promise<number[]> {
  await loaded;
  const known = Object.entries(pages.get(tabId) ?? {}).filter(([, f]) => f[want] && (anySite || f.own)).map(([id]) => Number(id));
  return [...new Set([...(first === undefined ? [] : [first]), ...known.sort((a, b) => a - b), 0])];
}

type Focused = { ok: boolean; count: number; point?: { x: number; y: number }; password: boolean; empty: boolean; rules?: PasswordRules };
type Target = { frameId: number; documentId?: string };
const ask = <T>(tabId: number, { frameId, documentId }: Target, message: object) =>
  chrome.tabs.sendMessage(tabId, message, documentId ? { documentId } : { frameId }).then((r) => r as T | undefined, () => undefined);

const WANTED: Record<SignInKind, keyof Fields> = { fill: 'fill', new: 'newPassword', code: 'code' };

/**
 * Puts the cursor in the page's field, and says in which frame. The sidebar has the keys after a click on it.
 * `password`: in the password's own field, when there is one. `anySite`: other sites' frames too, which only Chromium's own list may use.
 */
async function focusField(tab: chrome.tabs.Tab, field: SignInKind, frame: number | undefined, { password = false, anySite = false } = {}) {
  await chrome.flechaPrivate?.focus?.('page', tab.windowId).catch(() => undefined);
  for (const frameId of await framesOf(tab.id!, WANTED[field], frame, anySite)) {
    const target: Target = { frameId, documentId: pages.get(tab.id!)?.[frameId]?.documentId };
    const focused = await ask<Focused>(tab.id!, target, { flecha: 'sign-in-focus', field, password });
    if (focused?.ok) return { ...focused, target };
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
  if (!tab?.id) return;
  const at = passwordSite(tab.url) && (await focusField(tab, 'fill', frame, { anySite: true }));
  if (!at) return flashIn(tab.windowId, 'No password field here');
  if (!(await hold(tab.id, HOLDER))) return;
  try {
    await openList(tab.id, at.point);
    // Only Chromium knows if there was anything to list, so this asks; in incognito it never fills by itself.
    if (at.empty && !incognito) {
      flashIn(tab.windowId, 'Nothing listed? None saved yet');
      if (IS_MAC) sendToWindow(tab.windowId, 'apple-passwords', { site: passwordSite(tab.url), password: at.password, open: false });
    }
  } finally {
    await release(tab.id, HOLDER);
  }
}

/**
 * Apple's passwords, by way of the Passwords app and the clipboard. macOS adds Edit › AutoFill ›
 * Passwords… to every app, but it can't fill a password in a page: it goes through the page view's
 * input context, and Chromium has none for a password field (`inputContext` in
 * render_widget_host_view_cocoa.mm), so that the menu is grey there. So this puts the cursor in the
 * field, opens the app and says to paste. Nothing here reads the clipboard: you paste it yourself.
 */
export async function applePasswords(tabId: number | undefined) {
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined;
  if (!tab?.id) return;
  const at = passwordSite(tab.url) && (await focusField(tab, 'fill', undefined, { password: true }));
  if (at) sendToWindow(tab.windowId, 'apple-passwords', { site: passwordSite(tab.url), password: at.password, open: true });
  else flashIn(tab.windowId, signInKind(tab.id) === 'fill' ? 'This form is another site’s, inside the page' : 'No password field here');
}

/** More new password fields than any form has: a page can have thousands, and each takes a turn. */
const MAX_FIELDS = 5;

/** Types in the page's fields of one kind: `textsFor` gives each field's text, from the first one's answer. */
async function typeIn(tabId: number | undefined, kind: 'new' | 'code', frame: number | undefined, textsFor: (first: Focused) => string[]) {
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined;
  if (!tab?.id) return;
  const at = passwordSite(tab.url) && (await focusField(tab, kind, frame));
  if (!at) return flashIn(tab.windowId, kind === 'new' ? 'No new password field here' : 'No field for a code here');
  if (!(await hold(tab.id, HOLDER))) return;
  try {
    const texts = textsFor(at);
    let typed = 0;
    for (const [index, text] of texts.entries()) {
      const field = index ? await ask<Focused>(tab.id, at.target, { flecha: 'sign-in-focus', field: kind, index }) : at;
      // Never into whatever else has the cursor.
      if (!field?.ok) break;
      await send(tab.id, 'Input.insertText', { text });
      typed++;
    }
    if (typed < texts.length || (kind === 'new' && typed < at.count)) flashIn(tab.windowId, 'Only some of the fields were filled');
    else flashIn(tab.windowId, kind === 'new' ? 'Strong password filled' : 'Code filled');
  } finally {
    await release(tab.id, HOLDER);
  }
}

/** Types a new strong password in the page's new password fields. */
export const suggestPassword = (tabId: number | undefined, frame?: number) =>
  typeIn(tabId, 'new', frame, ({ rules, count }) => Array<string>(Math.min(count, MAX_FIELDS)).fill(strongPassword(rules)));

/** Types a one-time code: in one field, or a digit in each box. */
export const fillCode = (tabId: number | undefined, code: string) =>
  /^\d{4,8}$/.test(code) ? typeIn(tabId, 'code', undefined, ({ count }) => (count > 1 ? [...code] : [code])) : undefined;

/** Chromium's password manager, searched for this site. */
export function sitePasswordsPage(url: string | undefined): string {
  const site = passwordSite(url);
  return `chrome://password-manager/passwords${site ? `?q=${encodeURIComponent(site)}` : ''}`;
}
