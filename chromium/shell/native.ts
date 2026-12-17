/**
 * The shell's side of Flecha's native patches (0016+): what chrome.flechaPrivate does beyond
 * the window frame. background.ts calls registerNative(ctx) once, after the Store is loaded.
 *
 * Every call checks that the API is there, so the shell still runs on a Chromium without the
 * patch (stock Chromium, or a build older than the shell).
 */
import type { Store } from '../shared/store';
import { SHORTCUTS, SPACE_MODIFIER, keysFor } from './lib/shortcuts';
import { broadcast, callAs, caller, flashIn, handle, run as runHub, sendToWindow, windowOf } from './hub';
import type { WindowView } from '../shared/types';
import { flechaMenus } from './lib/menus';
import { t } from '../shared/i18n';
import { browserLanguage } from './language';
import { incognito, sessionKey } from './incognito';
import { PHONE } from './features/responsive';
import { SETTINGS_PAGE } from './settingsHandlers';
import { onPeekPage } from './peekWarning';

export interface NativeContext {
  store: Store;
  /**
   * Runs one of Flecha's commands, by id: every id in lib/shortcuts.ts (newTab,
   * toggleSidebar, …), plus `selectTab:1`…`selectTab:9` (⌘1…⌘9; 9 is the last tab) and
   * `selectSpace:1`…`selectSpace:9` (⌃1…⌃9). `windowId` is the window the key was pressed in.
   */
  run(command: string, windowId?: number): void;
  /** The Chromium tab of an open Flecha tab (background.ts's `live` map). */
  chromeTabId?(flechaId: string): number | undefined;
  /** The Flecha tab of a Chromium tab. */
  flechaTabId?(chromeId: number): string | undefined;
  /** The view of the window the running command is for (background.ts here()). */
  view(): WindowView;
  /** The view of a main window, by its id. */
  viewOfWindow(windowId: number): WindowView | undefined;
  /**
   * Forgets a Flecha tab's Chromium tab without closing it (it moved into a Flechinha), then
   * closes the Flecha tab. background.ts: `live.delete(id); rememberLive(); store.closeTab(id)`.
   */
  releaseTab?(flechaId: string): void;
  /**
   * A Chromium tab that moved into the main window ("Open in Flecha" from a Flechinha)
   * becomes an active Today tab in the active Space, like onCreated does for new tabs.
   */
  adoptTab?(chromeId: number): void;
}

const api = () => (chrome as { flechaPrivate?: typeof chrome.flechaPrivate }).flechaPrivate;
const has = <K extends keyof typeof chrome.flechaPrivate>(name: K) => typeof api()?.[name] === 'function';

// Events go on in the module's first turn, or Chromium drops the one that woke the
// background; they wait here until registerNative() hands over the context.
let resolveCtx!: (ctx: NativeContext) => void;
const ready = new Promise<NativeContext>((resolve) => (resolveCtx = resolve));
const when =
  <A extends unknown[]>(fn: (ctx: NativeContext, ...args: A) => void) =>
  (...args: A) =>
    void ready.then((ctx) => fn(ctx, ...args));

if (has('setShortcuts')) {
  chrome.flechaPrivate.onShortcut.addListener(
    when((ctx, command: string, windowId: number) =>
      // A menu item is for the window in front, which is the one it names.
      command.startsWith('menu:')
        ? callAs(ctx.viewOfWindow(windowId) ? { windowId } : undefined, () => runMenuCommand(ctx, command.slice(5), windowId))
        : ctx.run(command, windowId),
    ),
  );
}

// A new Flechinha opens with the size and place the last one was left at (patch 0046). The
// browser places the window, so it is right before it shows; the shell only remembers.
const PLACEMENT_KEY = 'flechinhaPlacement';
if (has('setFlechinhaBounds') && !incognito) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  chrome.windows.onBoundsChanged.addListener((window) => {
    const { id, left, top, width, height } = window;
    if (window.state !== 'normal' || left === undefined || top === undefined || !width || !height) return;
    // Once the drag or resize has settled, not at every step of it.
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!(await isFlechinhaWindow(id))) return;
      const bounds = { left, top, width, height };
      void chrome.flechaPrivate.setFlechinhaBounds(bounds);
      void chrome.storage.local.set({ [PLACEMENT_KEY]: bounds });
    }, 300);
  });
}

export function registerNative(ctx: NativeContext) {
  registerShortcuts(ctx);
  registerTheme(ctx);
  registerSplitRatio(ctx);
  registerFlechinha(ctx);
  registerPeek(ctx);
  registerAutoPictureInPicture(ctx);
  registerDownloads(ctx);
  registerDevToolsAndDefaultBrowser();
  registerMenus(ctx);
  resolveCtx(ctx);
}

// ---- the menu bar and Stay On Top (patch 0045) --------------------------------------------

/** Windows kept above other apps' windows. */
const onTop = new Set<number>();
let focusedWindow: number | undefined;
/** The Settings popup's window: it floats while any Flecha window stays on top, or it'd hide behind it. */
let settingsWindow: number | undefined;
const isSettings = (tab: chrome.tabs.Tab) =>
  (tab.pendingUrl ?? tab.url ?? '').startsWith(chrome.runtime.getURL(SETTINGS_PAGE));
let refreshMenus = () => {};

/** Spaces, Tabs and Archive in the menu bar (lib/menus.ts), sent again whenever they change. */
function registerMenus(ctx: NativeContext) {
  if (has('setAlwaysOnTop')) handle({ toggleStayOnTop: () => toggleStayOnTop() });
  // The browser keeps one menu bar for every window; the regular shell sets it.
  if (!has('setMenus') || incognito) return;
  let sent = '';
  refreshMenus = () => {
    const state = ctx.store.state;
    const menus = flechaMenus(state, {
      stayOnTop: focusedWindow !== undefined && (onTop.has(focusedWindow) || (focusedWindow === settingsWindow && onTop.size > 0)),
      peek: focusedWindow !== undefined && peekWindows.has(focusedWindow),
      keys: (id) => keysFor(state, id),
      spaceModifier: SPACE_MODIFIER,
      windowMenu: t('Window', {}, browserLanguage()),
    });
    const json = JSON.stringify(menus);
    if (json === sent) return;
    sent = json;
    void chrome.flechaPrivate.setMenus(menus).catch((err) => console.warn('Flecha shell: menus', err));
  };
  ctx.store.onChange(refreshMenus);
  chrome.windows.onFocusChanged.addListener((id) => {
    if (id === chrome.windows.WINDOW_ID_NONE) return;
    focusedWindow = id;
    refreshMenus();
  });
  chrome.windows.onRemoved.addListener((id) => {
    const wasOnTop = onTop.delete(id);
    if (id === settingsWindow) settingsWindow = undefined;
    else if (wasOnTop && !onTop.size) void floatSettings();
  });
  chrome.tabs.onCreated.addListener((tab) => {
    if (!isSettings(tab)) return;
    settingsWindow = tab.windowId;
    void floatSettings();
  });
  void chrome.windows.getLastFocused().then((w) => {
    focusedWindow = w.id;
    refreshMenus();
  });
}

/** Stay On Top: the window in front (or `windowId`) above other apps' windows, or back among them. */
async function toggleStayOnTop(windowId?: number) {
  const id = windowId ?? focusedWindow ?? (await chrome.windows.getLastFocused()).id;
  if (id === undefined || !has('setAlwaysOnTop')) return;
  const next = !onTop.has(id);
  await chrome.flechaPrivate.setAlwaysOnTop(next, id);
  if (next) onTop.add(id);
  else onTop.delete(id);
  await floatSettings();
  flashIn(id, next ? 'Stays on top of other apps' : 'Back among other windows');
  refreshMenus();
}

/** Settings floats while any Flecha window stays on top, and goes back among the others after. */
async function floatSettings() {
  if (!has('setAlwaysOnTop')) return;
  if (settingsWindow === undefined) settingsWindow = (await chrome.tabs.query({})).find(isSettings)?.windowId;
  if (settingsWindow === undefined) return;
  await chrome.flechaPrivate.setAlwaysOnTop(onTop.size > 0, settingsWindow).catch(() => undefined);
}

/** A `menu:` command from lib/menus.ts, chosen in window `windowId`. */
function runMenuCommand(ctx: NativeContext, command: string, windowId: number) {
  const at = command.indexOf(':');
  const what = at < 0 ? command : command.slice(0, at);
  const arg = at < 0 ? '' : command.slice(at + 1);
  const space = ctx.store.activeSpaceOf(ctx.view());
  switch (what) {
    case 'space':
      return void runHub('switchSpace', arg);
    case 'editSpace':
      return void runHub('editSpace', space.id);
    case 'isolate':
      return void runHub('setSpaceIsolated', space.id, !space.isolated);
    case 'resetPinned':
      return void runHub('resetSpaceTabs', space.id);
    case 'newFolder':
    case 'revealTab':
    case 'copyQuote':
    case 'swapSplit':
      return void runHub(what);
    case 'reopen': {
      const item = ctx.store.state.archive.find((a) => a.closedAt === Number(arg));
      if (item) runHub('settings:edit-archive', { op: 'reopen', closedAt: item.closedAt, url: item.url });
      return;
    }
    case 'stayOnTop':
      return void toggleStayOnTop(windowId >= 0 ? windowId : undefined);
  }
}

// ---- DevTools and the default browser (patch 0027) -----------------------------------------

const activeTabId = async () =>
  (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id ??
  (await chrome.tabs.query({ active: true, windowType: 'normal' }))[0]?.id;

/** { isDefault, canSet }, as UiState.defaultBrowser and Settings want it. */
export async function defaultBrowserState() {
  if (!has('isDefaultBrowser')) return { isDefault: false, canSet: false };
  return chrome.flechaPrivate.isDefaultBrowser();
}

/**
 * Hub commands: openDevTools(options?) on the active tab (options.console: the Console
 * panel), devTools() toggles them (⌥⌘I), makeDefaultBrowser() asks macOS and resolves with the
 * new state; isDefaultBrowser() resolves with it.
 */
function registerDevToolsAndDefaultBrowser() {
  if (!has('openDevTools')) return;
  const devTools = async (options: chrome.flechaPrivate.DevToolsOptions) => {
    const tabId = await activeTabId();
    if (tabId !== undefined) await chrome.flechaPrivate.openDevTools(tabId, options);
  };
  handle({
    openDevTools: (options?: { console?: boolean }) => devTools({ console: !!options?.console }),
    devTools: () => devTools({ toggle: true }),
    isDefaultBrowser: () => defaultBrowserState(),
    // ⌘F: Chromium's find bar, at the page area's top right (patch 0030).
    ...(has('showFindBar') ? { find: () => chrome.flechaPrivate.showFindBar(windowOf(caller())) } : {}),
    makeDefaultBrowser: () => chrome.flechaPrivate.makeDefaultBrowser(),
  });
}

// ---- Peek (patch 0026) -------------------------------------------------------------------

// The frame pages draw Peek's backdrop and toolbar from the 'peek' event, as in Electron's
// sendPeek(); while a Peek is open the browser keeps the frame over the whole window.
if (has('openPeek')) {
  chrome.flechaPrivate.onPeekChanged.addListener(
    when((_ctx, windowId: number, peek?: chrome.flechaPrivate.PeekState) => sendToWindow(windowId, 'peek', peek ?? null, windowId)),
  );
  chrome.flechaPrivate.onPeekChanged.addListener(when((_ctx, windowId: number, peek?: chrome.flechaPrivate.PeekState) => onPeekPage(windowId, peek?.url)));
}

// The windows with a Peek open, for the menu bar's Open Peek as Tab. The browser can't be
// asked, and the background can sleep under an open Peek, so the list lives in session storage.
const PEEKS_KEY = sessionKey('peekWindows');
const peekWindows = new Set<number>();
const peeksLoaded = chrome.storage.session.get(PEEKS_KEY).then((saved) => {
  for (const id of (saved[PEEKS_KEY] as number[] | undefined) ?? []) peekWindows.add(id);
  refreshMenus();
});
const setPeek = async (windowId: number, open: boolean) => {
  await peeksLoaded;
  if (peekWindows.has(windowId) === open) return;
  if (open) peekWindows.add(windowId);
  else peekWindows.delete(windowId);
  refreshMenus();
  await chrome.storage.session.set({ [PEEKS_KEY]: [...peekWindows] });
};
if (has('openPeek')) {
  chrome.flechaPrivate.onPeekChanged.addListener((windowId, peek) => void setPeek(windowId, !!peek));
  chrome.windows.onRemoved.addListener((windowId) => void setPeek(windowId, false));
}

/**
 * The page in a window's Peek, if it has one. The browser is asked each time: the background
 * can sleep under an open Peek, and wakes to the shortcut.
 */
export async function peekIn(windowId: number | undefined): Promise<chrome.flechaPrivate.PeekPage | undefined> {
  if (windowId === undefined || windowId < 0 || !has('getPeek')) return undefined;
  return chrome.flechaPrivate.getPeek(windowId).catch(() => undefined);
}

/** Runs a page shortcut on a window's Peek (lib/peekCommands.ts). */
export const peekCommand = (command: chrome.flechaPrivate.PeekAction, windowId: number) =>
  chrome.flechaPrivate.peekCommand(command, windowId);

/**
 * Settings -> Tabs -> Automatic Picture-in-Picture: while state.autoPictureInPicture is false,
 * a playing video or call no longer pops out when you switch tabs (setAutoPictureInPicture
 * sets Chromium's own content setting, so open pages follow at once).
 */
function registerAutoPictureInPicture(ctx: NativeContext) {
  // One setting for the profile, incognito included: the regular shell's.
  if (!has('setAutoPictureInPicture') || incognito) return;
  let sent: boolean | undefined;
  const apply = () => {
    const enabled = ctx.store.state.autoPictureInPicture !== false;
    if (enabled === sent) return;
    sent = enabled;
    void chrome.flechaPrivate.setAutoPictureInPicture(enabled);
  };
  apply();
  ctx.store.onChange(apply);
}

/**
 * Settings -> Downloads (patch 0074): the folder shown is Chromium's own, read at start and
 * after choosing one; "Ask where to save each file" sets Chromium's pref, as autoPictureInPicture does.
 */
function registerDownloads(ctx: NativeContext) {
  // One folder for the profile, incognito included: the regular shell's.
  if (!has('getDownloadsFolder') || incognito) return;
  void chrome.flechaPrivate.getDownloadsFolder().then((folder) => {
    if (folder !== ctx.store.state.downloadsFolder) ctx.store.setDownloads({ folder });
  });
  let sent: boolean | undefined;
  const apply = () => {
    const ask = !!ctx.store.state.askWhereToSave;
    if (ask === sent) return;
    sent = ask;
    void chrome.flechaPrivate.setPromptForDownload(ask);
  };
  apply();
  ctx.store.onChange(apply);
}

/** Opens the system's folder picker; a chosen folder becomes the downloads folder (patch 0074). */
export const chooseDownloadsFolder = has('chooseDownloadsFolder')
  ? async (store: Store) => {
      const folder = await chrome.flechaPrivate.chooseDownloadsFolder();
      if (folder) store.setDownloads({ folder });
    }
  : undefined;

/**
 * Hub commands openPeek(url), closePeek(), promotePeek() (the shell then adopts the new tab
 * through tabs.onCreated). Links leaving pinned tabs and favorites open in Peek while
 * state.peekPinnedLinks isn't false, natively (setPeekTabs); so do Shift+clicked links while
 * state.peekShiftClick isn't false (setShiftClickPeek).
 */
function registerPeek(ctx: NativeContext) {
  if (!has('openPeek')) return;
  handle({
    // In the window that asks; without one, the browser takes the window in front. The menu
    // bar's Open Peek as Tab names the window the keys were pressed in.
    openPeek: (url: string) => void chrome.flechaPrivate.openPeek(String(url), windowOf(caller())),
    closePeek: () => void chrome.flechaPrivate.closePeek(windowOf(caller())),
    promotePeek: async (windowId?: number) => {
      const id = typeof windowId === 'number' && windowId >= 0 ? windowId : windowOf(caller());
      await chrome.flechaPrivate.promotePeek(id);
      // features/passwordFill.ts: a sign-in form in it can take a saved password now.
      runHub('peekPromoted', id);
    },
  });

  // The browser keeps one switch for every window, incognito ones too: the regular shell's.
  if (has('setShiftClickPeek') && !incognito) {
    let shiftSent: boolean | undefined;
    const applyShift = () => {
      const enabled = ctx.store.state.peekShiftClick !== false;
      if (enabled === shiftSent) return;
      shiftSent = enabled;
      void chrome.flechaPrivate.setShiftClickPeek(enabled);
    };
    applyShift();
    ctx.store.onChange(applyShift);
  }

  // The browser keeps one list for every window; an incognito window has no pinned tabs.
  if (!ctx.chromeTabId || incognito) return;
  let sent = '';
  const apply = () => {
    const { state } = ctx.store;
    const ids =
      state.peekPinnedLinks === false
        ? []
        : Object.keys(state.tabs)
            .filter((id) => {
              const zone = ctx.store.locate(id)?.zone;
              return zone === 'pinned' || zone === 'favorites';
            })
            .map((id) => ctx.chromeTabId!(id))
            .filter((id): id is number => id !== undefined)
            .sort((a, b) => a - b);
    const key = ids.join(',');
    if (key === sent) return;
    sent = key;
    void chrome.flechaPrivate.setPeekTabs(ids);
  };
  apply();
  ctx.store.onChange(apply);
  // A pinned tab gets its Chromium tab when it's first opened.
  const soon = () => setTimeout(apply, 0);
  chrome.tabs.onCreated.addListener(soon);
  chrome.tabs.onRemoved.addListener(soon);
  // Put to sleep, it becomes another Chromium tab.
  chrome.tabs.onReplaced.addListener(soon);
}

// ---- Flechinha (patch 0023) --------------------------------------------------------------

/**
 * Flechinha, the small window for one page, as in the Electron version. Its frame page is
 * window.html?window=<id>&kind=flechinha. Hub commands:
 *  - newFlechinha(): an empty one (the new tab page), ⌥⌘N.
 *  - openFlechinha(url?, tabId?): with a Flecha tab id, that tab's page moves into it and the
 *    Flecha tab closes; otherwise it opens `url`.
 *  - flechinha:openInFlecha(windowId): its page moves back as an active Today tab.
 *  - flechinha:editAddress(windowId): its toolbar's address opens for typing.
 * Windows that are Flechinhas aren't Flecha's: isFlechinha(windowId) tells them apart.
 */
const flechinhas = new Set<number>();
/** Windows the browser has said aren't Flechinhas. */
const notFlechinhas = new Set<number>();
/** Whether a window is a Flechinha, from what this module has seen (synchronous, may lag). */
export const isFlechinha = (windowId: number | undefined) => windowId !== undefined && flechinhas.has(windowId);
/** Every open Flechinha's window, asked of the browser. */
export const flechinhaWindows = async (): Promise<number[]> => (has('getFlechinhas') ? chrome.flechaPrivate.getFlechinhas() : []);
/**
 * Whether a window is a Flechinha, asking the browser. Use this in tabs.onCreated: the event
 * for a new Flechinha's first tab arrives before openFlechinha() resolves.
 */
export async function isFlechinhaWindow(windowId: number | undefined) {
  if (windowId === undefined || !has('getFlechinhas')) return false;
  if (flechinhas.has(windowId)) return true;
  if (notFlechinhas.has(windowId)) return false;
  // A window is a Flechinha from the start or never, so one answer per window is enough.
  const is = (await chrome.flechaPrivate.getFlechinhas()).includes(windowId);
  (is ? flechinhas : notFlechinhas).add(windowId);
  return is;
}

function registerFlechinha(ctx: NativeContext) {
  if (!has('openFlechinha')) return;
  // Links from other apps (Flecha as the default browser) go to a Flechinha unless turned off.
  let linksSent: boolean | undefined;
  const applyLinks = () => {
    const enabled = ctx.store.state.openLinksInFlechinha !== false;
    if (enabled === linksSent) return;
    linksSent = enabled;
    void chrome.flechaPrivate.setOpenLinksInFlechinha(enabled);
  };
  // The regular shell's choice; links from other apps never go to an incognito window.
  if (!incognito) {
    applyLinks();
    ctx.store.onChange(applyLinks);
  }
  // The browser forgets the remembered placement when it quits.
  if (has('setFlechinhaBounds') && !incognito) {
    void chrome.storage.local.get(PLACEMENT_KEY).then((saved) => {
      const bounds = saved[PLACEMENT_KEY] as chrome.flechaPrivate.FlechinhaBounds | undefined;
      if (bounds) void chrome.flechaPrivate.setFlechinhaBounds(bounds);
    });
  }
  void chrome.flechaPrivate.getFlechinhas().then((ids) => ids.forEach((id) => flechinhas.add(id)));
  chrome.windows.onRemoved.addListener((id) => (flechinhas.delete(id), notFlechinhas.delete(id)));

  async function open(url?: string, flechaId?: string) {
    const tabId = flechaId !== undefined ? ctx.chromeTabId?.(flechaId) : undefined;
    const windowId = await chrome.flechaPrivate.openFlechinha(tabId !== undefined ? { tabId } : url ? { url } : {});
    flechinhas.add(windowId);
    if (tabId !== undefined && flechaId !== undefined) ctx.releaseTab?.(flechaId);
    return windowId;
  }

  handle({
    newFlechinha: () => open(),
    openFlechinha: (url?: string, tabId?: string) => open(typeof url === 'string' ? url : undefined, typeof tabId === 'string' ? tabId : undefined),
    'flechinha:openInFlecha': async (windowId: number) => {
      const tabId = await chrome.flechaPrivate.openInFlecha(Number(windowId));
      ctx.adoptTab?.(tabId);
    },
    // Its empty page's search field (flechaApi.ts) asks for the toolbar's address, as ⌘L does.
    'flechinha:editAddress': (windowId: number) => broadcast('flechinha:command', Number(windowId), 'openLocation'),
  });
}

// ---- split ratio (patch 0019) ------------------------------------------------------------

if (has('setSplitRatio')) {
  // Dragging the gap between the panes: the Store keeps the ratio (store.setSplitRatio clamps it).
  chrome.flechaPrivate.onSplitRatioChanged.addListener(
    when(async (ctx, tabId: number, ratio: number) => {
      // The split of the window the gap was dragged in.
      const view = ctx.viewOfWindow((await chrome.tabs.get(tabId).catch(() => undefined))?.windowId ?? -1);
      if (!view) return;
      const space = ctx.store.activeSpaceOf(view);
      // The responsive view sizes its own split (phoneRatio); the Space's ratio is for the next one.
      if (space.splitMode === 'responsive') return;
      if (space.split && ctx.flechaTabId?.(tabId) === space.split[0]) ctx.store.setSplitRatio(view, ratio);
    }),
  );
}

/** Each window's active Space's splitRatio on Chromium's split (patch 0019 also draws it flat, 8px apart). */
function registerSplitRatio(ctx: NativeContext) {
  if (!has('setSplitRatio') || !ctx.chromeTabId) return;
  /** The ratio last given to each split, by its left tab. */
  const sent = new Map<number, number>();
  const applyTo = async (view: WindowView) => {
    const space = ctx.store.activeSpaceOf(view);
    const left = space.split && ctx.chromeTabId!(space.split[0]);
    if (left === undefined || !space.split) return;
    const ratio = space.splitMode === 'responsive' ? await phoneRatio(left, ctx.chromeTabId!(space.split[1])) : (space.splitRatio ?? 0.5);
    if (ratio === undefined || sent.get(left) === ratio) return;
    // Fails until Chromium has made the split; tabs.onUpdated (splitViewId) tries again.
    void chrome.flechaPrivate.setSplitRatio(left, ratio).then(
      () => sent.set(left, ratio),
      () => undefined,
    );
  };
  const apply = async () => {
    for (const view of ctx.store.views) await applyTo(view);
  };
  void apply();
  ctx.store.onChange(() => void apply());
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if ('splitViewId' in info) void apply();
  });
  // The phone keeps its width when the window is resized.
  chrome.windows.onBoundsChanged.addListener(() => void apply());
}

/**
 * The ratio that leaves the right pane as wide as the phone, from the two panes' widths now
 * (their sum doesn't change with the ratio). Undefined until Chromium has laid both out.
 */
async function phoneRatio(left: number, right: number | undefined): Promise<number | undefined> {
  if (right === undefined) return undefined;
  const [a, b] = await Promise.all([chrome.tabs.get(left), chrome.tabs.get(right)]).catch(() => []);
  if (!a?.width || !b?.width) return undefined;
  const total = a.width + b.width;
  // Rounded so small layout differences don't resend the same split.
  return Math.round(Math.min(0.9, Math.max(0.1, (total - PHONE.width) / total)) * 1000) / 1000;
}

// ---- theme (patch 0018) ------------------------------------------------------------------

/** Settings' Appearance: Chromium's UI and pages' prefers-color-scheme follow state.theme. */
function registerTheme(ctx: NativeContext) {
  // The theme is the regular profile's; incognito windows are always dark (patch 0032).
  if (!has('setTheme') || incognito) return;
  let sent: string | undefined;
  const apply = () => {
    const theme = ctx.store.state.theme ?? 'system';
    if (theme === sent) return;
    sent = theme;
    void chrome.flechaPrivate.setTheme(theme);
  };
  apply();
  ctx.store.onChange(apply);
}

// ---- keyboard shortcuts (patch 0016) ----------------------------------------------------

/** Accelerator → command id, as setShortcuts() wants it: the fixed families, then yours. */
export function shortcutMap(state: Store['state']): Record<string, string> {
  const map: Record<string, string> = {};
  for (let i = 1; i <= 9; i++) {
    map[`CmdOrCtrl+${i}`] = `selectTab:${i}`;
    map[`${SPACE_MODIFIER}+${i}`] = `selectSpace:${i}`;
  }
  // ⌘O in a Flechinha: Open in Flecha, as in the Electron spike (the toolbar's button says so).
  // It stays so when openPeekAsTab, which has the same keys by default, is given others.
  map['CmdOrCtrl+O'] = 'openInFlecha';
  // Chromium's other zoom keys, ⌘⇧= (⌘+) and ⌘⇧−, are a slip away from split's ⌃⇧= and ⌃⇧−,
  // which the welcome tour asks for. Left to Chromium, they zoomed the new tab page, and with
  // it the sidebar, which shares its origin. Flecha's own zoom takes them, and leaves the new
  // tab page alone; your shortcuts, set after, still win.
  map['CmdOrCtrl+Shift+='] = 'zoomIn';
  map['CmdOrCtrl+Shift+-'] = 'zoomOut';
  for (const { id } of SHORTCUTS) {
    const keys = keysFor(state, id);
    if (keys) map[keys] = id;
  }
  return map;
}

function registerShortcuts(ctx: NativeContext) {
  if (!has('setShortcuts')) return;
  let sent = '';
  // While Settings records a shortcut the keys go to its page, not to Flecha's commands.
  let recording = false;
  const apply = () => {
    // The browser keeps one map for every window; the regular shell sets it.
    if (incognito) return;
    const map = recording ? {} : shortcutMap(ctx.store.state);
    const json = JSON.stringify(map);
    if (json === sent) return;
    sent = json;
    void chrome.flechaPrivate.setShortcuts(map).then((rejected) => {
      if (rejected.length) console.warn('Flecha shell: the browser could not read these shortcuts', rejected);
    });
  };
  apply();
  ctx.store.onChange(apply);
  handle({
    'settings:recording': (on: boolean) => {
      recording = !!on;
      apply();
    },
  });
}
