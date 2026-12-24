/**
 * "Refuse cookie banners" (state.refuseCookieBanners, off unless turned on in Settings): while
 * it's on, the content script cookieBanner.ts runs on every page and clicks the banner's
 * refusal. It asks here first, so a site you left out in its site menu keeps its banner, and a
 * page that reloads without remembering the refusal isn't answered over and over.
 *
 * Nothing is reported: what was answered is only remembered per open tab, for the session.
 */
import { sessionKey } from '../incognito';
import { boostMatches } from '../lib/boostFiles';
import { CookieAnswers } from '../lib/cookieAnswers';

const SCRIPT_ID = 'flecha-cookie-banners';

let applied: boolean | undefined;
let applying = Promise.resolve();

export function setRefuseCookies(enabled: boolean) {
  applying = applying.then(async () => {
    if (applied === enabled) return;
    applied = enabled;
    try {
      const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
      if (!enabled && existing.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
      if (!enabled || existing.length) return;
      await chrome.scripting.registerContentScripts([
        {
          id: SCRIPT_ID,
          matches: ['http://*/*', 'https://*/*'],
          js: ['cookieBanner.js'],
          runAt: 'document_idle',
          allFrames: true,
          // Banners in a frame without an address of its own (about:blank, srcdoc).
          matchOriginAsFallback: true,
          persistAcrossSessions: true,
        },
      ]);
    } catch (err) {
      applied = undefined;
      console.error('Flecha: refusing cookie banners failed', err);
    }
  });
  return applying;
}

// Each copy of the shell (regular, incognito) keeps its own.
const SESSION_KEY = sessionKey('cookieAnswers');
const answers = new CookieAnswers();
const loaded = chrome.storage.session.get(SESSION_KEY).then((saved) => answers.restore((saved[SESSION_KEY] as ReturnType<CookieAnswers['entries']> | undefined) ?? []));
const save = () => void chrome.storage.session.set({ [SESSION_KEY]: answers.entries() });
chrome.tabs.onRemoved.addListener((tabId) => void loaded.then(() => (answers.forget(tabId), save())));

let onChange: () => void = () => {};

type Rules = () => { on: boolean; exceptions: string[] };
let setRules: (rules: Rules) => void;
/** Known once the Store is; a page may ask as the background wakes. */
const rules = new Promise<Rules>((resolve) => (setRules = resolve));

async function mayAnswer(step: string, tabId: number, url: string, frame: { frameId?: number; documentId?: string }) {
  const [current] = await Promise.all([rules, loaded]);
  const { on, exceptions } = current();
  if (!on || exceptions.some((host) => boostMatches(url, host))) return false;
  const top = frame.frameId === 0 ? frame : await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
  if (step === 'panel') return answers.mayAnswerPanel(tabId, top?.documentId, Date.now());
  const before = answers.leftAloneOn(tabId);
  const may = answers.mayAnswer(tabId, new URL(url).host, top?.documentId, Date.now());
  save();
  if (answers.leftAloneOn(tabId) !== before) onChange();
  return may;
}

// The listener goes on as the background starts, so the message that woke it isn't lost.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.flecha !== 'cookie-banner' || sender.tab?.id === undefined || !sender.tab.url) return undefined;
  mayAnswer(String(message.step), sender.tab.id, sender.tab.url, sender).then(respond, () => respond(false));
  return true;
});

/** Follows the setting and the sites left out; `changed` when leftAlone() has something else to say. */
export function refuseCookies(current: Rules, changed: () => void) {
  onChange = changed;
  setRules(current);
}

/** Whether the page a tab shows is on a site whose banners are left alone because it forgets the refusal. */
export function leftAlone(chromeTabId: number | undefined, url: string) {
  const host = chromeTabId === undefined ? undefined : answers.leftAloneOn(chromeTabId);
  return !!host && URL.canParse(url) && new URL(url).host === host;
}
