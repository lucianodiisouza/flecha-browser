/**
 * Dark Mode from the background's side: registers its content script (darkMode.ts and .css) with
 * Chromium for the sites that get it, so it runs before their first paint, brings open pages in
 * line when a choice changes, and turns on the colours for a page that asks.
 *
 * The colours are Chromium's own (its auto dark mode), element by element, which it has for one
 * tab only through the DevTools protocol. So a tab holds the protocol (debuggee.ts) while its
 * page is shown dark, and only then: a page that is dark by itself, or long out of sight, lets go.
 *
 * Both copies of the shell share what is registered, so the incognito one leaves that alone and
 * only corrects its own pages, for choices made in its windows.
 */
import { darkFor, darkMatches, type DarkChoices } from '../lib/darkMode';
import { incognito } from '../incognito';
import { hold, isHeld, onDebuggerDetach, release } from './debuggee';
import type { DarkState, DarkTheme } from './darkMode';

const ID = 'flecha-dark-mode';
const FILES = { css: ['darkMode.css'], js: ['darkMode.js'] };

let choices: DarkChoices = {};
let applied: string | undefined;
let working = Promise.resolve();

const same = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((pattern) => b.includes(pattern));

async function register() {
  const wanted = choices.theme === 'light' ? undefined : darkMatches(choices);
  // Incognito pages are told macOS's look, whatever Flecha's theme.
  const js = choices.theme === 'dark' ? ['flechaIsDark.js', ...FILES.js] : FILES.js;
  const [existing] = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] });
  if (!wanted) return void (existing && (await chrome.scripting.unregisterContentScripts({ ids: [ID] })));
  if (existing && same(existing.matches, wanted.matches) && same(existing.excludeMatches, wanted.excludeMatches) && same(existing.js, js)) return;
  if (existing) await chrome.scripting.unregisterContentScripts({ ids: [ID] });
  await chrome.scripting.registerContentScripts([{ id: ID, ...wanted, ...FILES, js, runAt: 'document_start', persistAcrossSessions: true }]);
}

// ---- the colours -----------------------------------------------------------------

const HOLDER = 'dark-mode';
type Target = chrome.debugger.DebuggerSession;
const command = (target: Target, method: string, params: Record<string, unknown>) => chrome.debugger.sendCommand(target, method, params);

/** An incognito page that has dark colours only shows them when told that Flecha is dark. */
const tells = () => incognito && choices.theme === 'dark';

/** Turns the colours on or off in a page or a frame. Frames of other sites run apart from the page, so each is told. */
async function color(target: Target, on: boolean, tell: boolean) {
  if (incognito) await command(target, 'Emulation.setEmulatedMedia', { features: tell ? [{ name: 'prefers-color-scheme', value: 'dark' }] : [] });
  await command(target, 'Emulation.setAutoDarkModeOverride', on ? { enabled: true } : {});
  await command(target, 'Target.setAutoAttach', { autoAttach: on || tell, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] });
}

type Wanted = 'on' | 'already' | 'off';

/** Pages that hold the protocol for this, by tab, or by target for a Peek, and whether they have the colours. */
const colored = new Map<number | string, boolean>();
onDebuggerDetach((tabId) => colored.delete(tabId));

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method !== 'Target.attachedToTarget') return;
  const on = colored.get(source.tabId ?? source.targetId ?? '');
  if (on !== undefined) void color({ tabId: source.tabId, targetId: source.targetId, sessionId: String(params?.sessionId) }, on, tells()).catch(() => undefined);
});

/** What a page asks for (darkMode.ts): the colours, or none, because it is dark by itself or not to be dark. False if Chromium won't. */
async function answer(tabId: number, wanted: Wanted): Promise<boolean> {
  const on = wanted === 'on';
  const holds = on || (wanted === 'already' && tells());
  // A Peek opened as a tab was attached as a Peek.
  if (!holds && !isHeld(tabId, HOLDER) && !(await chrome.debugger.getTargets()).some((target) => target.tabId === tabId && target.attached)) return true;
  if (!(await hold(tabId, HOLDER))) return false;
  colored.set(tabId, on);
  const done = await color({ tabId }, on, holds && tells()).then(() => true, () => false);
  void dressFrames(tabId, on);
  if (!holds) {
    colored.delete(tabId);
    await release(tabId, HOLDER);
  }
  return done;
}

/** A Peek's page, by its address, which Chromium may know a moment after the page itself. */
async function peekWith(url: string, tries = 10): Promise<string | undefined> {
  const target = (await chrome.debugger.getTargets()).find((each) => each.type === 'page' && each.tabId === undefined && each.url === url);
  if (target || !tries) return target?.id;
  await new Promise((next) => setTimeout(next, 20));
  return peekWith(url, tries - 1);
}

/** The same for a page in a Peek, which isn't a tab. */
async function answerPeek(url: string, wanted: Wanted): Promise<boolean> {
  const on = wanted === 'on';
  const holds = on || (wanted === 'already' && tells());
  const targetId = await peekWith(url);
  if (!targetId) return false;
  if (holds) await chrome.debugger.attach({ targetId }, '1.3').catch(() => undefined);
  colored.set(targetId, on);
  const done = await color({ targetId }, on, holds && tells()).then(() => true, () => false);
  if (holds) return done;
  colored.delete(targetId);
  await chrome.debugger.detach({ targetId }).catch(() => undefined);
  return true;
}

/** The page's frames get the script for their pictures and odd blocks; those that come later, as they load (below). */
async function dressFrames(tabId: number, on: boolean) {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => undefined)) ?? [];
  for (const { frameId, url } of frames) if (frameId !== 0 && /^https?:/.test(url)) void setDark(tabId, on, frameId);
}

/** One answer at a time for each page, which may change its mind while its styles arrive. */
const answering = new Map<number | string, Promise<boolean>>();
function answerInTurn(page: number | string, wanted: Wanted) {
  const turn = (answering.get(page) ?? Promise.resolve(true)).then(() => (typeof page === 'number' ? answer(page, wanted) : answerPeek(page, wanted)));
  answering.set(page, turn);
  void turn.finally(() => answering.get(page) === turn && answering.delete(page));
  return turn;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  // Only a page's main frame asks. A Peek isn't a tab, so all it says of itself is its address.
  const page = sender.tab?.id ?? sender.url;
  if (message?.flecha === 'dark-page' && page !== undefined) {
    void answerInTurn(page, message.wanted).then(reply, () => reply(false));
    return true;
  }
  // A picture the page shows but its script can't read, being another site's: only looked at, to tell a drawing from a photo.
  if (message?.flecha === 'dark-picture' && /^https?:/.test(message.src)) {
    void readPicture(message.src).then(reply, () => reply(undefined));
    return true;
  }
});

const LARGEST_PICTURE = 1_000_000;

async function readPicture(src: string): Promise<string | undefined> {
  const response = await fetch(src, { credentials: 'omit', cache: 'force-cache' });
  const type = response.headers.get('content-type')?.split(';')[0] ?? '';
  if (!response.ok || !/^image\/[\w.+-]+$/.test(type) || Number(response.headers.get('content-length')) > LARGEST_PICTURE) return undefined;
  const file = await response.blob();
  if (file.size > LARGEST_PICTURE) return undefined;
  const reader = new FileReader();
  return new Promise((done, failed) => {
    reader.onload = () => done(String(reader.result));
    reader.onerror = failed;
    reader.readAsDataURL(new Blob([file], { type }));
  });
}

// ---- open pages --------------------------------------------------------------------

/** Pages it is on its way into: a second copy would fail. */
const injecting = new Map<string, Promise<unknown>>();

async function inject(target: chrome.scripting.InjectionTarget) {
  await chrome.scripting.insertCSS({ target, files: FILES.css });
  await chrome.scripting.executeScript({ target, files: FILES.js });
}

/** Turns Dark Mode on or off in an open page, or in a frame of one that has it. Undefined where extensions can't run. */
export async function setDark(tabId: number, on: boolean, frameId = 0): Promise<DarkState | undefined> {
  const target = { tabId, frameIds: [frameId] };
  const key = `${tabId}:${frameId}`;
  const theme: DarkTheme = frameId ? 'dark' : (choices.theme ?? 'system');
  // Undefined when it isn't in the page yet.
  const set = async () => (await chrome.scripting.executeScript({ target, args: [on, theme] as [boolean, DarkTheme], func: (next: boolean, theme: DarkTheme) => globalThis.flechaDarkMode?.set(next, theme) }))[0].result as DarkState | undefined;
  try {
    const state = await set();
    if (state || !on) return state ?? 'off';
    if (!injecting.has(key)) injecting.set(key, inject(target).finally(() => injecting.delete(key)));
    await injecting.get(key);
    return await set();
  } catch {
    return undefined;
  }
}

/** Follows the choices in the Store: called whenever it changes, and once as the background starts. */
export function syncDarkMode({ darkPages, darkSites, theme }: DarkChoices) {
  const key = JSON.stringify([!!darkPages, darkSites ?? {}, theme ?? 'system']);
  if (key === applied) return;
  const starting = applied === undefined;
  applied = key;
  choices = { darkPages, darkSites, theme };
  working = working.then(async () => {
    if (!incognito) await register().catch((err) => console.error('Flecha: Dark Mode couldn’t be registered', err));
    // As the background starts, open pages already are as they should be. An incognito one starts
    // with its first window, whose page may have been there before the choices were known.
    if (starting && !incognito) return;
    for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
      if (tab.id !== undefined && !tab.discarded) void setDark(tab.id, darkFor(choices, tab.url));
    }
  });
}

// A page kept from before a choice changed (back and forward), or a choice of an incognito window's own.
// The script goes in once the page is idle, after the registered one had its chance.
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
  if (frameId !== 0) return;
  const on = darkFor(choices, url);
  // The tab's last page may have had the colours, and this one doesn't run the script that would ask to do without.
  if (!on && colored.has(tabId)) void answerInTurn(tabId, 'off');
  if (incognito || choices.darkPages || Object.keys(choices.darkSites ?? {}).length) void setDark(tabId, on);
});
chrome.webNavigation.onDOMContentLoaded.addListener(({ tabId, frameId, url }) => {
  if (frameId !== 0 && /^https?:/.test(url) && colored.get(tabId)) void setDark(tabId, true, frameId);
});
