/**
 * window.flechinha for the Chromium build: the Electron Flechinha toolbar's API, run on the
 * window's own page through chrome.tabs. The toolbar is this window's frame page
 * (window.html?kind=flechinha, sent on to flechinha.html); see native.ts for the window.
 */
import type { FlechinhaApi, FlechinhaState, UiState } from '../shared/types';
import { resolveInput } from './lib/url';
import { reducedTransparency, shownTint } from './ui/glass';
import { tabHistory, type TabHistory } from './lib/tabHistory';
import { navigateTab } from './lib/navigate';
import { nextZoom } from './lib/zoom';
import { linkToCopy } from './lib/cleanLink';
import { cmd, on } from './client';
import { pasteCode } from './pasteCode';

const windowId = chrome.flechaPrivate.getWindowId();
const systemDark = matchMedia('(prefers-color-scheme: dark)');

let ui: UiState | undefined;
let tab: chrome.tabs.Tab | undefined;
const stateListeners: Array<(state: FlechinhaState) => void> = [];
const flashListeners: Array<(message: string) => void> = [];
const editListeners: Array<() => void> = [];

/** The new tab page shows as an empty Flechinha, as in Electron. */
const isBlank = (url = '') => !url || /^chrome:\/\/(newtab|new-tab-page)\/?$/.test(url) || url === 'about:blank';

let pageHistory: TabHistory = { canGoBack: false, canGoForward: false };
let historyAsked = 0;

function emit() {
  // Not before the page is known: an empty first state would open the address for editing.
  if (!ui || !tab) return;
  const space = ui.spaces.find((s) => s.id === ui!.activeSpaceId) ?? ui.spaces[0];
  const url = tab?.pendingUrl || tab?.url || '';
  const state: FlechinhaState = {
    url: isBlank(url) ? '' : url,
    title: isBlank(url) ? '' : tab?.title || url,
    favicon: tab?.favIconUrl,
    canGoBack: !isBlank(url) && pageHistory.canGoBack,
    canGoForward: !isBlank(url) && pageHistory.canGoForward,
    loading: tab?.status === 'loading',
    tint: shownTint(ui, systemDark.matches),
    glass: ui.glass,
    glassStrength: ui.glassStrength,
    space: { name: space.name, emoji: space.emoji },
    searchEngineName: ui.searchEngineName,
    signIn: isBlank(url) ? undefined : ui.signIn[String(tab.id)],
  };
  for (const cb of stateListeners) cb(state);
  paintWindow(state.tint);
}

/**
 * The window behind the page (the gap around it) wears the toolbar's tint: the browser draws
 * it, in the colour setFrame() gives it. A Flechinha's sidebar mode is ignored, and its frame
 * never covers the window.
 */
let painted: string | undefined;
function paintWindow(tint: string) {
  if (tint === painted || typeof chrome.flechaPrivate?.setFrame !== 'function') return;
  painted = tint;
  void windowId.then((id) => chrome.flechaPrivate.setFrame({ sidebar: 'hidden', overlay: false, background: tint }, id));
}

/** Asks the page where it is in its history; the last ask is the one that counts. */
async function refreshHistory() {
  const asked = ++historyAsked;
  if (tab?.id === undefined) return;
  const answer = await tabHistory(tab.id);
  if (asked !== historyAsked) return;
  pageHistory = answer;
  emit();
}

async function refresh() {
  [tab] = await chrome.tabs.query({ windowId: await windowId, active: true });
  emit();
  void refreshHistory();
}

on('state', (state: UiState) => {
  ui = state;
  emit();
});
for (const query of [systemDark, reducedTransparency]) query.addEventListener('change', emit);
chrome.tabs.onUpdated.addListener(async (_id, info, updated) => {
  if (updated.windowId === (await windowId) && updated.active) {
    tab = updated;
    emit();
    if (info.status === 'complete' || info.url) void refreshHistory();
  }
});
chrome.tabs.onActivated.addListener(async (info) => info.windowId === (await windowId) && void refresh());

const flash = (message: string) => flashListeners.forEach((cb) => cb(message));
on('flechinha:flash', flash);

/** Runs fn on the window's page, if it has one. */
const onPage = (fn: (tabId: number) => unknown) => async () => {
  if (!tab) await refresh();
  if (tab?.id !== undefined) await fn(tab.id);
};

/**
 * Writes the clipboard. ⇧⌘C leaves the page focused, not the toolbar, and the clipboard only
 * takes writes from the focused document, so the toolbar borrows focus for it (as windowUi does).
 */
async function writeClipboard(text: string) {
  if (document.hasFocus()) return navigator.clipboard.writeText(text);
  const id = await windowId;
  await chrome.flechaPrivate.focus('frame', id);
  try {
    await navigator.clipboard.writeText(text);
  } finally {
    await chrome.flechaPrivate.focus('page', id);
  }
}

const api: FlechinhaApi = {
  onState: (cb) => void stateListeners.push(cb),
  onEditAddress: (cb) => void editListeners.push(cb),
  onFlash: (cb) => void flashListeners.push(cb),
  ready: () => {
    cmd('ready')();
    void refresh();
  },
  back: onPage((id) => chrome.tabs.goBack(id).catch(() => undefined)),
  forward: onPage((id) => chrome.tabs.goForward(id).catch(() => undefined)),
  reload: onPage((id) => chrome.tabs.reload(id)),
  stop: onPage((id) => chrome.scripting.executeScript({ target: { tabId: id }, func: () => window.stop() }).catch(() => undefined)),
  navigate: (input) =>
    void onPage(async (id) => {
      await navigateTab(id, resolveInput(input, ui?.searchEngine));
      // Keys go to the page again, not to the toolbar the address was typed in.
      await chrome.flechaPrivate.focus('page', await windowId).catch(() => undefined);
    })(),
  copyLink: () => {
    const url = tab?.url;
    if (url && !isBlank(url))
      void writeClipboard(linkToCopy(url, ui?.cleanLinks)).then(
        () => flash('Link copied'),
        (err) => console.error('Flecha shell: copying failed', err),
      );
  },
  signIn: onPage((id) => {
    const kind = ui?.signIn[String(id)];
    if (kind === 'code') return pasteCode(flash, id);
    cmd(kind === 'new' ? 'suggestPassword' : 'fillPassword')(id);
  }),
  openInFlecha: () => void windowId.then((id) => cmd('flechinha:openInFlecha')(id)),
  close: () => void windowId.then((id) => chrome.windows.remove(id)),
};

// What the shortcuts about a page do here, where the toolbar has no button for them.
const zoom = (step: number) =>
  onPage(async (id) => {
    // An empty Flechinha shows the shell's own page, as a main window's new tab does.
    if (isBlank(tab?.pendingUrl || tab?.url)) return;
    await chrome.tabs.setZoom(id, nextZoom(await chrome.tabs.getZoom(id), step));
  })();
const pageCommands: Record<string, () => unknown> = {
  zoomIn: () => zoom(1),
  zoomOut: () => zoom(-1),
  actualSize: () => zoom(0),
  hardReload: onPage((id) => chrome.tabs.reload(id, { bypassCache: true })),
  find: () => windowId.then((id) => chrome.flechaPrivate.showFindBar(id)),
  devTools: onPage((id) => chrome.flechaPrivate.openDevTools(id, { toggle: true })),
  muteTab: onPage((id) => chrome.tabs.update(id, { muted: !tab?.mutedInfo?.muted })),
  summarizePage: onPage((id) => !isBlank(tab?.pendingUrl || tab?.url) && cmd('openAi')('summarize', id)),
  copyMarkdown: () => {
    const url = tab?.url;
    if (!url || isBlank(url)) return;
    return writeClipboard(`[${tab?.title || url}](${linkToCopy(url, ui?.cleanLinks)})`).then(() => flash('Markdown link copied'));
  },
};

// The few shortcuts a Flechinha answers itself; the background sends them to its window.
on('flechinha:command', async (target: number, command: string) => {
  if (target !== (await windowId)) return;
  // openPeekAsTab is the main window's name for the same keys: a Flechinha has no Peek.
  if (command === 'openInFlecha' || command === 'openPeekAsTab') api.openInFlecha();
  else if (command === 'openLocation') {
    // The shortcut leaves the page focused: the field takes keys once the toolbar has the focus.
    await chrome.flechaPrivate.focus('frame', target).catch(() => undefined);
    editListeners.forEach((cb) => cb());
  }
  else if (command === 'copyLink') api.copyLink();
  else if (command === 'closeTab') api.close();
  else if (command === 'reload') api.reload();
  else if (command === 'back') api.back();
  else if (command === 'forward') api.forward();
  else void Promise.resolve(pageCommands[command]?.()).catch((err) => console.error(`Flecha shell: "${command}" failed in a Flechinha`, err));
});

window.flechinha = api;
