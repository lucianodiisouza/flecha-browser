/**
 * window.flecha for the Chromium build: the same API the Electron preload gives the sidebar,
 * over the shell's port. Imported before the sidebar code so it is there when that runs.
 */
import { SIDEBAR_SLIDE_MS } from './lib/sidebarSlide';
import type { FlechaApi, PaletteMode, UiState } from '../shared/types';
import { reducedTransparency, shownTint } from './ui/glass';
import { cmd, invoke, on } from './client';
import { askSnooze, confirmDeleteSpace, copy, setupWindowUi, showMenu } from './windowUi';
import { findInHistory } from './findPages';
import { saveSiteDialog } from './siteCopyDialog';
import { incognito } from './incognito';
import { navigateTab } from './lib/navigate';
import { pasteCode } from './pasteCode';
import { isShared, ownDownloads } from './lib/ownDownloads';
import { resolveInput } from './lib/url';
import { t } from '../shared/i18n';

const surface = document.documentElement.dataset.surface;
const systemDark = matchMedia('(prefers-color-scheme: dark)');
/** Flecha's own browser draws the window frame from window.html; stock Chromium has the side panel. */
const framed = typeof chrome.flechaPrivate?.setFrame === 'function';
if (framed) document.documentElement.dataset.frame = '';
// An incognito window's pages: one Space of tabs, always dark (shell.css, incognito.ts).
if (incognito) document.documentElement.dataset.incognito = '';

/**
 * The background sends the Space's light colour; dark mode darkens it here. Pages follow
 * Chromium's appearance (the system's), not Flecha's theme setting, until a native patch
 * applies that setting to Chromium; the tint follows the same thing so text stays readable.
 */
const stateListeners: Array<(state: UiState) => void> = [];
let lastState: UiState | undefined;
function emitState(state: UiState) {
  lastState = state;
  const shown = { ...state, tint: shownTint(state, systemDark.matches), faviconUrls: siteIcons };
  for (const cb of stateListeners) cb(shown);
  applyFrame();
}
on('state', emitState);

/** Icons the background fetched from the sites themselves, by host; they arrive once each. */
const siteIcons: Record<string, string> = {};
on('site-icons', (icons: Record<string, string>) => {
  Object.assign(siteIcons, icons);
  if (lastState) emitState(lastState);
});

// The frame page lays its window out: the background says how, this page adds the colour.
let frameState: { sidebar: chrome.flechaPrivate.SidebarMode; overlay: boolean } | undefined;
const windowId = surface === 'window' && framed ? chrome.flechaPrivate.getWindowId() : undefined;
let appliedSidebar: chrome.flechaPrivate.SidebarMode | undefined;
let frameDelay: ReturnType<typeof setTimeout> | undefined;
function applyFrame() {
  if (!windowId || !frameState || !lastState) return;
  // Hiding the docked sidebar: the page area keeps its place while the sidebar slides out (app.ts).
  const sliding = appliedSidebar === 'docked' && frameState.sidebar === 'hidden' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  clearTimeout(frameDelay);
  if (sliding) {
    frameDelay = setTimeout(() => ((appliedSidebar = 'hidden'), applyFrame()), SIDEBAR_SLIDE_MS);
    return;
  }
  appliedSidebar = frameState.sidebar;
  const background = shownTint(lastState, systemDark.matches);
  void windowId.then((id) => chrome.flechaPrivate.setFrame({ ...frameState!, background }, id));
}
on('frame', (state) => {
  frameState = state;
  applyFrame();
});

/**
 * A Flechinha's empty page is this new tab page too. What it opens belongs in its own window:
 * the background's commands act on the main window, which a Flechinha isn't part of. Asked
 * each time, since Open in Flecha moves the page to the main window.
 */
async function ownFlechinha(): Promise<chrome.tabs.Tab | undefined> {
  if (surface !== 'newtab' || typeof chrome.flechaPrivate?.getFlechinhas !== 'function') return undefined;
  try {
    const tab = await chrome.tabs.getCurrent();
    return tab?.id !== undefined && (await chrome.flechaPrivate.getFlechinhas()).includes(tab.windowId) ? tab : undefined;
  } catch {
    return undefined;
  }
}

/** Opens what was typed or picked on the new tab page in this tab: a Flechinha's own, or the window's active one. */
async function navigateHere(input: string) {
  const tab = await ownFlechinha();
  if (!tab) return cmd('navigate')(input);
  await navigateTab(tab.id!, resolveInput(input, lastState?.searchEngine));
}

/** The new tab page's search field: the window's command bar, or in a Flechinha, its address. */
async function openPaletteHere(mode: PaletteMode) {
  const tab = await ownFlechinha();
  if (tab) cmd('flechinha:editAddress')(tab.windowId);
  else cmd('openPalette')(mode);
}

const paletteListeners: Array<(mode: PaletteMode) => void> = [];
const renameListeners: Array<(tabId: string) => void> = [];
setupWindowUi({ rename: (tabId) => renameListeners.forEach((cb) => cb(tabId)), state: () => lastState });
for (const query of [systemDark, reducedTransparency]) query.addEventListener('change', () => lastState && emitState(lastState));

const api: FlechaApi = {
  onState: (cb) => void stateListeners.push(cb),
  // The command bar lives in the sidebar; new tab pages have their own search.
  onPalette: (cb) => {
    if (surface !== 'panel' && surface !== 'window') return;
    paletteListeners.push(cb);
    on('palette', cb);
  },
  // Only a window's frame page is given the keyboard, and so the keys being let go.
  onTabSwitch: (cb) => surface === 'window' && on('tab-switch', cb),
  onEditSpace: (cb) => on('edit-space', cb),
  onRenameTab: (cb) => {
    renameListeners.push(cb);
    on('rename-tab', cb);
  },
  onPeek: (cb) => on('peek', cb),
  onPeekSignIn: (cb) => on('peek:signIn', cb),
  onDownloads: (cb) => on('downloads', cb),
  onSpaceNote: (cb) => on('space-note', cb),
  onTourKey: (cb) => on('tour-key', cb),
  onFlash: (cb) => on('flash', cb),
  ready: cmd('ready'),
  searchHistory: (query) => invoke('searchHistory', query),
  searchPages: (query) => invoke('searchPages', query),
  findInHistory,
  topSites: () => invoke('topSites'),
  // Extensions can't read other apps' icons; the onboarding falls back to the name.
  appIcon: async () => undefined,
  detectBrowsers: () => invoke('detectBrowsers'),
  importBrowser: (id) => invoke('importBrowser', id),
  importBrowserCookies: (id) => invoke('importBrowserCookies', id),
  // On the new tab page, what you type opens in this tab.
  newTab: surface === 'newtab' ? (input) => void navigateHere(input) : cmd('newTab'),
  navigate: surface === 'newtab' ? (input) => void navigateHere(input) : cmd('navigate'),
  activate: cmd('activate'),
  close: cmd('close'),
  goHome: cmd('goHome'),
  back: cmd('back'),
  forward: cmd('forward'),
  reload: cmd('reload'),
  switchSpace: cmd('switchSpace'),
  moveSpace: cmd('moveSpace'),
  newSpace: cmd('newSpace'),
  updateSpace: cmd('updateSpace'),
  setPinnedCollapsed: cmd('setPinnedCollapsed'),
  setLocalServersCollapsed: cmd('setLocalServersCollapsed'),
  setTabSelection: cmd('setTabSelection'),
  onDrmSite: (cb) => on('drm-site', cb),
  onApplePasswords: (cb) => on('apple-passwords', cb),
  openInSafari: cmd('openInSafari'),
  onGraphicsOff: (cb) => on('graphics-off', cb),
  restartFlecha: () => invoke('restartFlecha'),
  newFolder: cmd('newFolder'),
  moveToNewFolder: cmd('moveToNewFolder'),
  ignoreLocalPort: cmd('ignoreLocalPort'),
  setSpaceIsolated: cmd('setSpaceIsolated'),
  // Electron asks first, in a message box; the page asks in its own dialog.
  deleteSpace: (id) => void confirmDeleteSpace(id),
  // Electron pops native menus; the page draws them, from items the background builds.
  tabMenu: (id) => void showMenu('tabMenu', id),
  passwordMenu: () => void showMenu('passwordMenu', ''),
  spaceMenu: (id) => void showMenu('spaceMenu', id),
  folderMenu: (id) => void showMenu('folderMenu', id),
  moveFolder: cmd('moveFolder'),
  toggleFolder: cmd('toggleFolder'),
  agentFolderMenu: (id) => void showMenu('agentFolderMenu', id),
  toggleAgentFolder: cmd('toggleAgentFolder'),
  blockAgent: cmd('agents:block'),
  renameFolder: cmd('renameFolder'),
  moveTab: cmd('moveTab'),
  clearToday: cmd('clearToday'),
  // Brings over Flecha's own Electron state (~/Library/Application Support/Flecha/flecha-state.json).
  importMenu: async () => {
    // Flecha's native host reads it straight from disk; the file picker is for when it isn't installed.
    const json = await invoke<string | undefined>('nativeHost:flechaState').catch(() => undefined);
    if (json) {
      if (confirm(t('Replace your Spaces and tabs with those of Flecha (Electron)?'))) cmd('importFlechaState')(json);
      return;
    }
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (file) cmd('importFlechaState')(await file.text());
    };
    input.click();
  },
  // The frame grows over the page first, as in Electron; the side panel just opens it. A new
  // tab page has no command bar of its own, so it asks the window's, as ⌘T does.
  openPalette: surface === 'newtab' ? (mode) => void openPaletteHere(mode) : surface === 'window' ? cmd('openPalette') : (mode) => paletteListeners.forEach((cb) => cb(mode)),
  closePalette: surface === 'window' ? cmd('closePalette') : () => undefined,
  showTabSwitch: () => cmd('setOverlay')('tabSwitch', true),
  endTabSwitch: cmd('endTabSwitch'),
  tabPreviews: (ids) => invoke('tabPreviews', ids),
  toggleSidebar: cmd('toggleSidebar'),
  setSidebarPeek: cmd('setSidebarPeek'),
  // The page can write the clipboard itself; the background has no document to do it from.
  copyText: (text, message) => void copy(String(text), typeof message === 'string' ? message : 'Link copied'),
  renameTab: cmd('renameTab'),
  toggleMute: cmd('toggleMute'),
  snoozeTab: (id, wakeAt) => (wakeAt === undefined ? void askSnooze(id) : cmd('snoozeTab')(id, wakeAt)),
  capturePage: cmd('capturePage'),
  clearSiteData: cmd('clearSiteData'),
  setSitePermission: cmd('setSitePermission'),
  leaveCookieBanners: cmd('leaveCookieBanners'),
  zoom: cmd('zoom'),
  openDevTools: cmd('openDevTools'),
  openSettings: cmd('openSettings'),
  toggleResponsive: cmd('toggleResponsive'),
  showConsole: cmd('showConsole'),
  editBoost: cmd('editBoost'),
  openAi: cmd('openAi'),
  compareTabs: cmd('compareTabs'),
  tidyTabs: cmd('tidyTabs'),
  undoTidyTabs: cmd('undoTidyTabs'),
  openWriting: cmd('openWriting'),
  openBoostsFolder: cmd('openBoostsFolder'),
  splitWith: cmd('splitWith'),
  swapSplit: cmd('swapSplit'),
  toggleStayOnTop: cmd('toggleStayOnTop'),
  setTabDragging: cmd('setTabDragging'),
  dropToSplit: cmd('dropToSplit'),
  splitNew: cmd('splitNew'),
  closePeek: cmd('closePeek'),
  // Chromium opens a download only in answer to a click, which a message to the background loses.
  openDownload: (id) => {
    if (typeof chrome.downloads?.open !== 'function' || id.startsWith('copy:')) return cmd('openDownload')(id);
    void chrome.downloads.search({ limit: 0 }).then((all) => {
      const item = ownDownloads(all, incognito).find((one) => one.id === Number(id));
      if (item?.state !== 'complete') return;
      // An incognito download's number can be a regular one's too, which would open instead.
      return isShared(all, item.id) ? cmd('revealDownload')(id) : chrome.downloads.open(item.id);
    });
  },
  revealDownload: cmd('revealDownload'),
  cancelDownload: cmd('cancelDownload'),
  keepDownload: cmd('keepDownload'),
  deleteDownload: cmd('deleteDownload'),
  clearDownloads: cmd('clearDownloads'),
  promotePeek: cmd('promotePeek'),
  finishOnboarding: cmd('finishOnboarding'),
  setPreferences: cmd('setPreferences'),
  makeDefaultBrowser: cmd('makeDefaultBrowser'),
  newFlechinha: cmd('newFlechinha'),
  onExtensions: (cb) => on('extensions', cb),
  openExtension: async (id, name, anchor) => {
    if (!windowId) return;
    await chrome.flechaPrivate.openExtensionAction(id, anchor, await windowId).catch(() => cmd('flash')(t('{name} isn’t available on this page', { name })));
  },
  extensionMenu: (id) => void showMenu('extensionMenu', id),
  moveExtension: cmd('moveExtension'),
  setExtensionsCollapsed: cmd('setExtensionsCollapsed'),
  onRevealTab: (cb) => on('reveal-tab', cb),
  revealTab: cmd('revealTab'),
  setFolderEmoji: cmd('setFolderEmoji'),
  setTabEmoji: cmd('setTabEmoji'),
  resetSpaceTabs: cmd('resetSpaceTabs'),
  mediaControl: cmd('mediaControl'),
  liveSubtitles: cmd('liveSubtitles'),
  makeSubtitles: cmd('makeSubtitles'),
  stopSubtitles: cmd('stopSubtitles'),
  subtitlesAction: cmd('subtitlesAction'),
  subtitlesMenu: () => void showMenu('subtitlesMenu', ''),
  captureFullPage: cmd('captureFullPage'),
  copyQuote: cmd('copyQuote'),
  toggleReader: cmd('toggleReader'),
  toggleDarkSite: cmd('toggleDarkSite'),
  exportSpaces: cmd('exportSpaces'),
  fillPassword: cmd('fillPassword'),
  suggestPassword: cmd('suggestPassword'),
  pasteCode: () => void pasteCode(cmd('flash')),
  applePasswords: cmd('applePasswords'),
  openApplePasswords: cmd('openApplePasswords'),
  sitePasswords: cmd('sitePasswords'),
  newTorWindow: cmd('newTorWindow'),
  newPrivateWindow: cmd('newPrivateWindow'),
  newIdentity: cmd('newIdentity'),
  newCircuit: cmd('newCircuit'),
  openOnionVersion: cmd('openOnionVersion'),
  retryConnection: cmd('retryConnection'),
  checkConnection: cmd('checkConnection'),
  getSpaceNote: (id) => invoke<string | undefined>('getSpaceNote', id).then((note) => note ?? ''),
  editSpaceNote: (id, base, text, from) => invoke<string | undefined>('editSpaceNote', id, base, text, from),
  addPageToNotes: cmd('addPageToNotes'),
  savePage: () => cmd('saveSite')({ scope: 'page' }),
  saveSite: () => void saveSiteDialog(),
};

window.flecha = api;
