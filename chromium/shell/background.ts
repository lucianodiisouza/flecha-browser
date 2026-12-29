/**
 * The shell's background: Flecha's Store, kept in step with real Chromium tabs.
 *
 * The Store is the source of truth, as in Electron. A Flecha tab only gets a Chromium tab
 * once it is opened (like Electron only made a view for it then), so a sidebar of a hundred
 * pinned tabs costs nothing until you use them. Chromium tabs that pages open themselves
 * (links to a new tab, window.open) become Flecha tabs.
 */
import { NOTE_LIMIT, Store, findFolder, hasNote, linkRuleSpace, pinnedTabIds, type StatePersistence } from '../shared/store';
import { isBrowserPage, resolveInput, searchEngine } from './lib/url';
import { IS_MAC, shortcutHints, type ShortcutId } from './lib/shortcuts';
import { describe as describeEnvironment } from './lib/environments';
import type { BrowserState, DropTarget, PinnedNode, SearchEngineId, TabInfo, UiState, WindowView } from '../shared/types';
import { broadcast, broadcastEach, call, callAs, caller, flashIn, handle, listen, onConnect, sendToWindow, type Page } from './hub';
import { graphicsNews } from './graphics';
import { hold, release, send } from './features/debuggee';
import type { MenuRun } from './protocol';
import type { MenuEntry } from './settingsUi';
import { spaceMenuLabel } from './ui/spaceIcons';
import { openSettings, registerSettings } from './settingsHandlers';
import { registerNativeHost } from './nativeHost';
import { SiteIcons } from './siteIcons';
// Loaded on the first turn: its modules add webNavigation and message listeners as they load.
import { registerFeatures, type Features } from './features';
import { registerDrmSites } from './features/drmSites';
// Also loaded on the first turn, for the shortcut event that may have woken the background.
import { defaultBrowserState, flechinhaWindows, isFlechinhaWindow, peekCommand, peekIn, registerNative } from './native';
import { peekShortcut } from './lib/peekCommands';
import { registerDownloads } from './downloads';
// On the first turn too, for the magnet link or the finished .torrent file that woke the background.
import { registerTorrents } from './torrents';
import { registerSiteCopy } from './siteCopy';
// Loaded on the first turn too: it listens for the other copy of the shell.
import { cycleWindow } from './windowCycle';
import { stepRecent, type RecentWalk } from './lib/recentTabs';
import { parseSavedWindows, reopenOrder, savedOnDesktop, type SavedWindow } from './lib/savedWindows';
import { registerExtensions } from './extensions';
import { watchFramePages } from './frameRecovery';
import { registerSiteControls } from './siteControls';
import { Favicons } from './favicons';
import { tabHistory } from './lib/tabHistory';
import { linkToCopy } from './lib/cleanLink';
import { navigateTab } from './lib/navigate';
import { addPageToNote, mergeEdit } from './lib/notes';
import { nextZoom } from './lib/zoom';
import { SpacesBackup, dayOf, parseSpaces, spacesJson } from './lib/spacesBackup';
import { momentLabel, nextWake, snoozeChoices } from './lib/snooze';
import { SLEEP_AFTER_HOURS, pageAwake, siteOf, tabAwake, type AwakeReason } from './lib/tabSleep';
import { isDevUrl } from './lib/consoleBadge';
import { pageScroll, pageUse, scrollPage } from './tabSleep';
import { MAX_PAGES } from './lib/aiCompare';
import { ClosedWindows } from './lib/closedWindows';
import { followLanguage } from './language';
import { t, tn } from '../shared/i18n';
import { dropPlace } from './lib/tearOff';
import { followedPreferences, incognito, incognitoState, sessionKey } from './incognito';
import { clearLastSession } from './features/privacy';
// Loaded on the first turn: it answers for the relay, and holds pages back until it is there.
import { addressFor, addressForNewTab, begun as connectionBegun, connectionView, heldAddress, hostEvents, inPrivateFlecha, isRelayed, mayFetchIcon, registerConnection, windowPreferences } from './connection';
import { countTabs, registerTailscale, tailscaleIn, tailscaleView } from './tailscale';

const STATE_KEY = 'state';
/** Flecha tab id ↔ Chromium tab id, for the tabs that are open. Kept across background restarts. */
const LIVE_KEY = 'live';
/** Each window's view of the Store, by window id, the window last in front first. Kept across background restarts. */
const VIEWS_KEY = 'views';
/** The main windows as they are, kept across sessions for the next one to open again (lib/savedWindows.ts). */
const WINDOWS_KEY = 'windows';
/** Set once this session's first background run has looked at the last session's windows. */
const BEGUN_KEY = 'sessionBegun';
/** Tabs that work for Flecha and aren't anyone's: a site being saved is read in one (siteCopy.ts). */
const WORK_KEY = 'workTabs';
/** How long Flecha must outlive a closed window before it is forgotten: quitting closes them all first. */
const FORGET_CLOSED_MS = 3000;
const ARCHIVE_ALARM = 'archive-stale';
const SNOOZE_ALARM = 'wake-snoozed';
const SLEEP_ALARM = 'sleep-idle';
/** When each tab was last in use (sleepTab), by Flecha id. Kept across background restarts. */
const USED_KEY = 'used';
/** Shortcuts that mean the same in a Flechinha as in a main window: they are about no window's tabs. */
const ANYWHERE: ReadonlySet<string> = new Set(['settings', 'shortcuts', 'newFlechinha']);

const live = new Map<string, number>();
const flechaIdFor = (chromeId: number) => [...live].find(([, c]) => c === chromeId)?.[0];
/** Chromium tabs we're closing ourselves, so their events aren't taken as the user's. */
const ours = new Set<number>();
/** The tabs under WORK_KEY: no Space has them and the sidebar doesn't show them. */
const workTabs = new Set<number>();
const rememberWork = () => chrome.storage.session.set({ [sessionKey(WORK_KEY)]: [...workTabs] });
/** Tabs we're creating right now: Chromium may announce them before create() returns their id. */
let creating = 0;

/**
 * One of Flecha's main windows. The Spaces and tabs are everyone's (the Store); a window has
 * its own view of them, its own command bar and overlays, and its own page history buttons.
 */
interface Win {
  /** The Chromium window. -1: not open yet (a tab was asked for while Flecha had no window). */
  id: number;
  view: WindowView;
  frame: { paletteOpen: boolean; sidebarPeek: boolean; tabDragging: boolean; overlays: Set<string> };
  nav: UiState['nav'];
  navAsked: number;
  /** Tabs selected in its sidebar (⌘- or ⇧-click), in sidebar order. Not saved. */
  selected: string[];
  /** A blank tab that keeps the window open while it shows none of Flecha's tabs. */
  placeholder?: number;
  /** Recent tab (lib/recentTabs.ts): where its walk back through this window's tabs is. */
  recentWalk?: RecentWalk;
}

/** The window each Chromium tab is in, for pages that are tabs (a new tab page) to know theirs. */
const tabWindows = new Map<number, number>();
chrome.tabs.onCreated.addListener((tab) => tab.id !== undefined && void tabWindows.set(tab.id, tab.windowId));
chrome.tabs.onAttached.addListener((tabId, info) => void tabWindows.set(tabId, info.newWindowId));
chrome.tabs.onRemoved.addListener((tabId) => void tabWindows.delete(tabId));

/** A page that is there this long after it was closed, in ms, is asking whether to leave it. */
const ASKS_AFTER = 700;

const parseState = (json: unknown) => {
  try {
    return typeof json === 'string' ? (JSON.parse(json) as BrowserState) : undefined;
  } catch {
    return undefined;
  }
};

async function start() {
  await connectionBegun;
  const given = windowPreferences();
  const stored = (await chrome.storage.local.get(STATE_KEY))[STATE_KEY] as string | undefined;
  const saved = given ? JSON.stringify(given) : stored;
  // An incognito window's tabs live in session storage, under keys of its own (incognito.ts);
  // the regular state only gives it your preferences.
  const own = incognito ? ((await chrome.storage.session.get(sessionKey(STATE_KEY)))[sessionKey(STATE_KEY)] as string | undefined) : saved;
  const persistence: StatePersistence = incognito
    ? {
        load: () => parseState(own) ?? incognitoState(parseState(saved)),
        save: (json) => void chrome.storage.session.set({ [sessionKey(STATE_KEY)]: json }),
      }
    : {
        // The normal windows of a private window's Flecha begin with your preferences too, and nothing else of yours.
        load: () => (stored ? (JSON.parse(stored) as BrowserState) : given ? incognitoState(given as BrowserState) : undefined),
        save: (json) => void chrome.storage.local.set({ [STATE_KEY]: json }),
      };
  const store = new Store(persistence);
  // A normal window opened in a private window's Flecha (⌘N) isn't a first start.
  if (inPrivateFlecha() && !incognito) store.setOnboarded(true);
  await clearLastSession(store.state).catch((err) => console.error('Flecha shell: clearing the last session failed', err));
  for (const tab of await chrome.tabs.query({})) if (tab.id !== undefined) tabWindows.set(tab.id, tab.windowId);
  followLanguage(store);

  // ---- the windows --------------------------------------------------------------------
  // The Store is one, for every window; each main window has a view of it (store.ts,
  // WindowView). A command acts on the window it came from (here()), a Chromium event on the
  // window it happened in. Flechinhas and popups aren't main windows.

  const wins = new Map<number, Win>();
  /** Stands in while Flecha has no window: a tab opened into it opens a window. */
  let limbo: Win | undefined;
  const closed = new ClosedWindows();
  const makeWin = (id: number, view: WindowView): Win => ({
    id,
    view,
    frame: { paletteOpen: false, sidebarPeek: false, tabDragging: false, overlays: new Set() },
    nav: { canGoBack: false, canGoForward: false, zoom: 100 },
    navAsked: 0,
    selected: [],
  });
  const winOf = (view: WindowView | undefined) => (limbo?.view === view ? limbo : [...wins.values()].find((w) => w.view === view));
  const rememberViews = () =>
    void chrome.storage.session.set({
      [sessionKey(VIEWS_KEY)]: store.views.flatMap((view) => {
        const win = winOf(view);
        return win && win.id >= 0 ? [[win.id, view]] : [];
      }),
    });

  /** The window last in front. */
  function focused(): Win {
    const front = winOf(store.views[0]);
    if (front) return front;
    limbo = makeWin(-1, store.createView());
    store.attachView(limbo.view);
    return limbo;
  }
  const winFor = (page: Page | undefined) => {
    const id = page?.windowId ?? (page?.tabId !== undefined ? tabWindows.get(page.tabId) : undefined);
    return (id !== undefined ? wins.get(id) : undefined) ?? focused();
  };
  /**
   * The window a command is for: the one whose page sent it or whose keys were pressed, else
   * the window last in front (Settings, a Flechinha, the coding agent). Ask in the handler's
   * first turn (hub.ts caller()), and keep the answer across an `await`.
   */
  const here = () => winFor(caller());

  /** Whether this session's first window has taken up where the last session left off. */
  let resumed = false;
  /** A window being opened for the tabs in limbo. */
  let opening: Promise<unknown> | undefined;
  const winsOpening = new Map<number, Promise<Win | undefined>>();
  /** The main window with this id, known from now on; undefined for a Flechinha, a popup or a window that is gone. */
  function ensureWin(windowId: number | undefined): Promise<Win | undefined> {
    if (windowId === undefined || windowId < 0) return Promise.resolve(undefined);
    const have = wins.get(windowId) ?? winsOpening.get(windowId);
    if (have) return Promise.resolve(have);
    const pending = (async () => {
      await opening;
      const window = wins.has(windowId) ? undefined : await chrome.windows.get(windowId).catch(() => undefined);
      if (!window || window.type !== 'normal' || (await isFlechinhaWindow(windowId))) return wins.get(windowId);
      await opening;
      if (wins.has(windowId)) return wins.get(windowId);
      // Closed while the browser was asked about it: closeWin found nothing to forget, so a
      // view now would outlive it.
      if (closed.has(windowId)) return undefined;
      // Flecha's first window after having none takes limbo's place; another one opens in the
      // Space of the window it was opened from, which is the one in front.
      let view: WindowView;
      // The last session's windows still to open: this one takes the place of the one that was
      // on its desktop, as a window Chromium begins with does, and limbo, empty, makes way.
      if (limbo && !store.activeTabOf(limbo.view) && lastSession.length) {
        store.detachView(limbo.view);
        limbo = undefined;
      }
      if (limbo && !store.activeTabOf(limbo.view)) {
        view = limbo.view;
        limbo = undefined;
        // Nothing was opened in limbo: the window takes up where the last one left off, its
        // tab and its Recent Tab history, in the Space limbo is in.
        if (store.views.length === 1) {
          store.detachView(view);
          view = store.createView({ from: view, resume: true });
        }
      } else {
        view = await viewForNewWindow(windowId);
        if (closed.has(windowId)) return undefined;
      }
      resumed = true;
      const win = makeWin(windowId, view);
      wins.set(windowId, win);
      store.attachView(view);
      if (window.focused) store.focusView(view);
      rememberViews();
      if (lastSession.length) void reopenLastSession().then(sync);
      return win;
    })().finally(() => winsOpening.delete(windowId));
    winsOpening.set(windowId, pending);
    return pending;
  }

  /** A window closed: its tabs stay in the sidebar, and no window shows them. */
  function closeWin(windowId: number) {
    const win = wins.get(windowId);
    closed.add(windowId, !!win);
    if (!win) return;
    forgetSoon(win);
    wins.delete(windowId);
    store.detachView(win.view);
    rememberViews();
    // At once: with Flecha's last window the background may go before the usual save.
    store.saveNow();
  }

  /** A window came to the front: Settings, Flechinhas and the menu bar follow it. */
  function onFocus(windowId: number) {
    const win = wins.get(windowId);
    // A window moved to another desktop says nothing; coming back to it is the next thing it does.
    if (win) saveWindowsSoon();
    if (!win || store.views[0] === win.view) return;
    store.focusView(win.view);
    rememberViews();
  }

  // ---- the last session's windows (lib/savedWindows.ts) ---------------------------------
  // Flecha's windows are saved as they are, with their place and what puts each back on its
  // desktop, and the next session opens them again. Chromium's own session restore would
  // bring its tabs along, which are the shell's to open.

  const canRestore = !incognito && typeof chrome.flechaPrivate?.createWindow === 'function';
  /** Where each window is, as last seen: a closed window can't be asked. */
  const places = new Map<number, Pick<SavedWindow, 'bounds' | 'restoration' | 'desktop'>>();
  /** Windows that closed a moment ago, still among the saved ones (FORGET_CLOSED_MS). */
  const justClosed: SavedWindow[] = [];
  /** Windows Chromium began the session with, which make way for the saved ones. */
  const standIns = new Set<number>();
  /** The last session's windows, until this one has opened them. Only its first background run has any. */
  let lastSession: SavedWindow[] = [];
  /** The one of them that was in front, which this session begins on. */
  let lastFront: SavedWindow | undefined;
  /** Whether the last session had one window only: whatever window this one begins with is it. */
  let lastWasOne = false;
  const desktopOf = (windowId: number) =>
    typeof chrome.flechaPrivate?.getWindowDesktop === 'function' ? chrome.flechaPrivate.getWindowDesktop(windowId).catch(() => '') : Promise.resolve('');

  async function notePlace(windowId: number) {
    const [window, restoration, desktop] = await Promise.all([
      chrome.windows.get(windowId).catch(() => undefined),
      chrome.flechaPrivate.getWindowRestoration(windowId).catch(() => undefined),
      desktopOf(windowId),
    ]);
    const was = places.get(windowId);
    const { left, top, width, height } = window ?? {};
    // Minimized or in full screen, its bounds aren't where it goes back to.
    const bounds = window?.state === 'normal' && left !== undefined && top !== undefined && width && height ? { left, top, width, height } : was?.bounds;
    places.set(windowId, { bounds, restoration: restoration || was?.restoration, desktop: desktop || was?.desktop });
  }

  async function saveWindows() {
    const open = store.views.flatMap((view) => {
      const win = winOf(view);
      return win && win.id >= 0 && !standIns.has(win.id) ? [win] : [];
    });
    await Promise.all(open.map((win) => notePlace(win.id)));
    const windows: SavedWindow[] = [...open.filter((win) => wins.has(win.id)).map((win) => ({ view: win.view, ...places.get(win.id) })), ...justClosed];
    // With no window there is nothing new to say: the last ones stay saved, for the next start.
    if (windows.length) await chrome.storage.local.set({ [WINDOWS_KEY]: windows });
  }
  let saveWindowsTimer: ReturnType<typeof setTimeout> | undefined;
  function saveWindowsSoon() {
    if (!canRestore) return;
    clearTimeout(saveWindowsTimer);
    saveWindowsTimer = setTimeout(() => void saveWindows().catch((err) => console.warn('Flecha shell: saving the windows failed', err)), 1000);
  }

  /**
   * A window closed. Quitting Flecha closes every window, and those are the ones to open
   * again, so it stays among the saved ones until Flecha has outlived it for a while.
   */
  function forgetSoon(win: Win) {
    const place = places.get(win.id);
    places.delete(win.id);
    if (!canRestore || standIns.delete(win.id)) return;
    const closed: SavedWindow = { view: win.view, ...place };
    justClosed.push(closed);
    // While quitting, the windows still open can be asked where they are one last time.
    void saveWindows().catch(() => undefined);
    setTimeout(() => {
      justClosed.splice(justClosed.indexOf(closed), 1);
      saveWindowsSoon();
    }, FORGET_CLOSED_MS);
  }

  /**
   * The view of a window Chromium opened by itself. As a session begins that is one window,
   * on the desktop in view, whatever the last session had. It is the one saved window; or, of
   * several, the one that was on this desktop; or it stands in until they are open again
   * (reopenLastSession).
   */
  async function viewForNewWindow(windowId: number): Promise<WindowView> {
    // With a window open, the new one starts in its Space; with none, where the last one left off.
    if (!lastSession.length) return store.createView(resumed && store.views.length ? { from: store.views[0] } : { resume: true });
    const mine = lastWasOne ? lastSession[0] : savedOnDesktop(lastSession, await desktopOf(windowId));
    if (!mine || !lastSession.includes(mine)) {
      standIns.add(windowId);
      return store.createView();
    }
    lastSession = lastSession.filter((window) => window !== mine);
    // Where it was on that desktop; one window alone stays where Chromium put it.
    if (!lastWasOne) {
      places.set(windowId, { bounds: mine.bounds, restoration: mine.restoration, desktop: mine.desktop });
      if (mine.bounds) void chrome.windows.update(windowId, mine.bounds).catch(() => undefined);
    }
    return mine.view;
  }

  /**
   * Opens the rest of the last session's windows, each on its desktop and where it was, then
   * closes the window Chromium began with if it could take no saved one's place. Their new
   * tab pages only hold them open until sync() shows their tabs.
   */
  async function reopenLastSession() {
    const windows = lastSession;
    const front = lastFront;
    lastSession = [];
    const mine: Promise<void> = (async () => {
      creating++;
      try {
        for (const { window, focused } of reopenOrder(windows, front)) {
          const id = await chrome.flechaPrivate.createWindow({ bounds: window.bounds, restoration: window.restoration, focused }).catch((err) => {
            console.warn('Flecha shell: reopening a window failed', err);
            return undefined;
          });
          if (id === undefined) continue;
          const win = makeWin(id, window.view);
          win.placeholder = (await chrome.tabs.query({ windowId: id }))[0]?.id;
          wins.set(id, win);
          store.attachView(window.view);
          places.set(id, { bounds: window.bounds, restoration: window.restoration, desktop: window.desktop });
          // The restoration holds the place it was taken at; the saved bounds are the later word.
          if (window.bounds) void chrome.windows.update(id, window.bounds).catch(() => undefined);
        }
      } finally {
        creating--;
      }
    })();
    // Windows that show up meanwhile wait for these (ensureWin).
    opening = mine;
    await mine;
    if (opening === mine) opening = undefined;
    if (front && store.views.includes(front.view)) store.focusView(front.view);
    rememberViews();
    // None of them opened: the window Chromium began with is Flecha's window after all.
    if (![...wins.keys()].some((id) => !standIns.has(id))) return standIns.clear();
    for (const id of standIns) void chrome.windows.remove(id).catch(() => undefined);
  }

  {
    const saved = new Map(((await chrome.storage.session.get(sessionKey(VIEWS_KEY)))[sessionKey(VIEWS_KEY)] as Array<[number, WindowView]> | undefined) ?? []);
    const flechinhas = new Set(await flechinhaWindows());
    const open = (await chrome.windows.getAll({ windowTypes: ['normal'] })).flatMap((w) => (w.id !== undefined && !flechinhas.has(w.id) ? [w.id] : []));
    const front = (await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined))?.id;
    // As they were last in front; after a background restart that is the order they were saved in.
    const order = [...new Set([...[...saved.keys()].filter((id) => open.includes(id)), ...open.filter((id) => id === front), ...open])];
    resumed = saved.size > 0;
    // Only as the browser starts: later, with no window left, a new window is just a new window.
    const begun = (await chrome.storage.session.get(sessionKey(BEGUN_KEY)))[sessionKey(BEGUN_KEY)];
    if (!begun) void chrome.storage.session.set({ [sessionKey(BEGUN_KEY)]: true });
    if (!begun && !resumed && canRestore && store.state.restoreWindows !== false) {
      lastSession = parseSavedWindows((await chrome.storage.local.get(WINDOWS_KEY))[WINDOWS_KEY]);
      lastFront = lastSession[0];
      lastWasOne = lastSession.length === 1;
    }
    for (const id of order) {
      const view = saved.get(id) ?? (await viewForNewWindow(id));
      resumed = true;
      wins.set(id, makeWin(id, view));
      store.attachView(view);
    }
    rememberViews();
  }
  // The rest of the last session's windows open once the window that is there has its
  // sidebar and its tab: it shows Chromium's own blank look until start() is through. With no
  // window yet, the first one to show up opens them (ensureWin).
  const reopenAfterStart = lastSession.length > 0 && wins.size > 0;
  const isPlaceholder = (chromeId: number | undefined) => chromeId !== undefined && [...wins.values()].some((w) => w.placeholder === chromeId);

  let nativeHost: ReturnType<typeof registerNativeHost> | undefined;
  let spacesBackup: SpacesBackup | undefined;
  let features: Features | undefined;
  // Asked of macOS on start and whenever a window takes focus (the user may have changed it in System Settings).
  let defaultBrowser: UiState['defaultBrowser'] = { isDefault: false, canSet: false };
  const refreshDefaultBrowser = async () => {
    const next = await defaultBrowserState().catch(() => defaultBrowser);
    if (next.isDefault === defaultBrowser.isDefault && next.canSet === defaultBrowser.canSet) return;
    defaultBrowser = next;
    sendState();
  };
  const restored = (await chrome.storage.session.get(sessionKey(LIVE_KEY)))[sessionKey(LIVE_KEY)] as Record<string, number> | undefined;
  const chromeTabs = await chrome.tabs.query({});
  const existing = new Set(chromeTabs.map((t) => t.id));
  /** A snoozed tab may still have its Chromium tab, asleep and out of sight (putAway). */
  const isSnoozed = (id: string | undefined) => id !== undefined && !!store.state.snoozed?.some((s) => s.id === id);
  for (const [id, chromeId] of Object.entries(restored ?? {})) if (existing.has(chromeId) && (store.state.tabs[id] || isSnoozed(id))) live.set(id, chromeId);
  if (!restored) store.archiveStale();
  // Those that came due while Flecha was closed.
  if (!incognito) store.wakeSnoozed();
  // None of an earlier incognito session's tabs are left: this is a new one, which starts empty.
  if (incognito && !live.size && (Object.keys(store.state.tabs).length || store.state.archive.length)) {
    store.replaceState(incognitoState(parseState(saved)));
  }
  if (incognito) {
    // Settings change the regular state; incognito windows follow your preferences.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[STATE_KEY]) return;
      const prefs = followedPreferences(parseState(changes[STATE_KEY].newValue));
      const keys = Object.keys(prefs) as Array<keyof BrowserState>;
      if (keys.some((k) => JSON.stringify(prefs[k]) !== JSON.stringify(store.state[k]))) store.replaceState({ ...store.state, ...prefs });
    });
    // The last incognito window closed: its tabs are forgotten.
    chrome.windows.onRemoved.addListener(async () => {
      if ((await chrome.windows.getAll()).length) return;
      await chrome.storage.session.remove([sessionKey(STATE_KEY), sessionKey(LIVE_KEY)]);
    });
  }
  // What an earlier run of the background was working in stopped with it.
  for (const id of ((await chrome.storage.session.get(sessionKey(WORK_KEY)))[sessionKey(WORK_KEY)] as number[] | undefined) ?? []) {
    ours.add(id);
    await chrome.tabs.remove(id).catch(() => ours.delete(id));
  }
  // Tabs Chromium opened before we were running: its start page shows the active Flecha tab
  // (closing it would close the window), anything else becomes a Flecha tab.
  for (const tab of await chrome.tabs.query({})) {
    if ([...live.values()].includes(tab.id!) || isShellPage(tab)) continue;
    const win = wins.get(tab.windowId);
    if (!win) {
      // A popup's page is a tab too, kept where it is; a Flechinha's isn't one of Flecha's tabs.
      if (!(await isFlechinhaWindow(tab.windowId))) live.set(addTab(focused().view, url(tab), { activate: false }).id, tab.id!);
      continue;
    }
    const active = store.activeTabOf(win.view);
    // In a Space with its own cookies the start page is in the wrong partition: it only holds the
    // window open until sync() opens the tab in its Space's partition. Taken over, it would report
    // the new tab page first, and the tab would reopen there blank, its address lost.
    const isolated = !!active && !!store.locate(active.id)?.space?.isolated && typeof chrome.flechaPrivate?.createTab === 'function';
    if (isStartPage(tab) && active && isolated && win.placeholder === undefined) win.placeholder = tab.id;
    else if (isStartPage(tab) && active && isolated) {
      ours.add(tab.id!);
      void chrome.tabs.remove(tab.id!);
    } else if (isStartPage(tab) && active && !live.has(active.id)) {
      live.set(active.id, tab.id!);
      // A blank tab reloads the new tab page: Chromium drew its own before the shell was loaded.
      void chrome.tabs.update(tab.id!, { url: active.url === 'about:blank' ? 'chrome://newtab/' : active.url, active: true });
    } else if (isStartPage(tab) && !active && win.placeholder === undefined) {
      win.placeholder = tab.id;
      void chrome.tabs.update(tab.id!, { url: 'chrome://newtab/' });
    } else if (isStartPage(tab)) {
      ours.add(tab.id!);
      void chrome.tabs.remove(tab.id!);
    } else live.set(addTab(win.view, url(tab), { activate: tab.active }).id, tab.id!);
  }

  /** A Flecha tab for an address; the new tab page and empty addresses make a blank "New Tab". */
  function addTab(view: WindowView, address: string, opts: Parameters<Store['addTab']>[2]) {
    const blank = !address || address === 'about:blank' || isStartPage({ url: address } as chrome.tabs.Tab);
    const tab = store.addTab(view, blank ? 'about:blank' : address, opts);
    if (blank) store.updateTab(tab.id, { title: 'New Tab' });
    return tab;
  }

  // Icons fetched from the sites themselves, for those Chromium has none of yet.
  const siteIcons = new SiteIcons((icons) => broadcast('site-icons', icons), mayFetchIcon);
  // Graphics acceleration that Chromium turned off stays off until Flecha is started again: the
  // sidebar says so, once. A few seconds after a page came up, so as not to slow it down.
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    if (frameId !== 0) return;
    setTimeout(async () => {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (tab?.active && !(await isFlechinhaWindow(tab.windowId))) void sayGraphics(tab.windowId);
    }, 3000);
  });
  async function sayGraphics(windowId: number) {
    const news = await graphicsNews();
    if (news === 'back') flashIn(windowId, 'Graphics acceleration is back');
    else if (news) {
      toWindow(windowId, 'graphics-off', {
        still: news === 'still off',
        // Flecha's helper restarts it, on a Mac (native-host/restart.ts); incognito windows have none.
        canRestart: IS_MAC && !!nativeHost,
        windowsReopen: canRestore && store.state.restoreWindows !== false,
      });
    }
  }
  const favicons = new Favicons(
    () => sendStateSoon(),
    (hosts) => void siteIcons.want(hosts),
  );
  /** Chromium tabs that are asleep: open, their page discarded. */
  const asleep = new Set(chromeTabs.flatMap((t) => (t.discarded && t.id !== undefined ? [t.id] : [])));
  const waking = new Set<number>();
  let onScreen = new Set<string>();
  const used = new Map(Object.entries(((await chrome.storage.session.get(sessionKey(USED_KEY)))[sessionKey(USED_KEY)] as Record<string, number> | undefined) ?? {}));
  const rememberLive = () => {
    countTabs();
    void chrome.storage.session.set({ [sessionKey(LIVE_KEY)]: Object.fromEntries(live) });
  };

  /** The tab that last played sound, for the sidebar's media card (not saved). */
  let media: UiState['media'];

  /** The state as a window shows it: everyone's Spaces and tabs, with its own Space, active tabs and sidebar. */
  function uiState(win: Win, sidebar: boolean): UiState {
    const tabs = Object.fromEntries(Object.entries(store.state.tabs).map(([id, { history, ...tab }]) => [id, tab]));
    const active = store.activeTabOf(win.view);
    // Settings has every Space and tab, whatever its window lists.
    const state = sidebar ? store.listFor(win.view) : store.stateFor(win.view);
    return {
      ...state,
      // The notes travel on their own (space-note events), not with every change of tab.
      spaces: state.spaces.map(({ note, ...space }) => space),
      notedSpaces: state.spaces.filter((s) => hasNote(s.note)).map((s) => s.id),
      tabs,
      searchEngineName: searchEngine(store.state.searchEngine).name,
      // The light tint; pages darken it themselves, since only they know the system appearance.
      tint: store.activeSpaceOf(win.view).color,
      sidebarMode: sidebarMode(win),
      environment: active ? describeEnvironment(active.url, store.state.environments) : undefined,
      localServers: (features?.localServers() ?? []).filter((s) => !store.state.ignoredLocalPorts?.includes(s.port)),
      consoleErrors: features?.consoleErrors() ?? {},
      asleep: [...asleep].flatMap((chromeId) => flechaIdFor(chromeId) ?? []),
      boostedHosts: features?.boostedHosts() ?? [],
      signIn: features?.signIn() ?? {},
      cookieBannersLeft: features?.cookieBannersLeft() ?? [],
      canUndoTidy: features?.canUndoTidy(win.view.activeSpaceId) ?? false,
      faviconHosts: favicons.list(),
      faviconUrl: favicons.url,
      shortcuts: shortcutHints(store.state),
      defaultBrowser,
      agent: nativeHost?.agentActivity(),
      agentFolders: nativeHost?.sessions.folders(state.spaces.find((s) => s.id === state.activeSpaceId)!),
      // It holds a password; what the pages need of it, torrents.ts tells them.
      torrents: undefined,
      // Only while it's still a tab, and it isn't the one on screen.
      media: media && store.state.tabs[media.tabId] && live.has(media.tabId) && !asleep.has(live.get(media.tabId)!) ? media : undefined,
      subtitling: features?.subtitling(),
      nav: win.nav,
      connection: connectionView(active?.url, active && live.get(active.id)),
      tailscale: tailscaleView(win.view.activeSpaceId, active && live.get(active.id)),
    };
  }

  /** Every page gets the state of its window; pages of no window that of the window in front. */
  const sendState = () => {
    const states = new Map<string, UiState>();
    broadcastEach('state', (page) => {
      const win = winFor(page);
      const sidebar = page.windowId !== undefined;
      const key = `${win.id} ${sidebar}`;
      if (!states.has(key)) states.set(key, uiState(win, sidebar));
      return [states.get(key)];
    });
    for (const win of wins.values()) sendFrame(win);
  };

  // ---- the window frame, as the Electron spike's Browser.layout() --------------
  // The frame page applies it (chrome.flechaPrivate.setFrame), since only a page knows
  // whether the system is in dark mode for the background colour.
  const sidebarMode = (win: Win): chrome.flechaPrivate.SidebarMode => (win.view.sidebarVisible ? 'docked' : win.frame.sidebarPeek ? 'floating' : 'hidden');
  function sendFrame(win: Win) {
    // The frame covers the whole window while it draws over the page.
    const overlay = win.frame.paletteOpen || win.frame.tabDragging || win.frame.overlays.size > 0 || !store.state.onboarded;
    toWindow(win.id, 'frame', { sidebar: sidebarMode(win), overlay });
  }
  const hasFrame = () => typeof chrome.flechaPrivate?.setFrame === 'function';
  /**
   * An event for one window's sidebar. Stock Chromium has no frame pages, and its side panels
   * don't say which window they are in: there, every page gets it.
   */
  function toWindow(windowId: number, name: string, ...args: unknown[]) {
    if (hasFrame()) sendToWindow(windowId, name, ...args);
    else broadcast(name, ...args);
  }
  /** A short message in a window's sidebar. */
  const flash = (win: Win, message: string) => flashIn(win.id, message);
  /** During the welcome tour, a shortcut is reported to it instead of acting. Returns whether it was. */
  function tourKey(command: string | undefined) {
    if (store.state.onboarded || !command) return false;
    broadcast('tour-key', command);
    return true;
  }

  function openPalette(mode: string, win = here()) {
    // The tour asks you to try the real shortcuts and shows what they do.
    if (tourKey(({ 'new-tab': 'newTab', navigate: 'openLocation', split: 'splitNew' } as Record<string, string>)[mode])) return;
    win.frame.paletteOpen = true;
    sendFrame(win);
    toWindow(win.id, 'palette', mode);
    if (hasFrame() && win.id >= 0) void chrome.flechaPrivate.focus('frame', win.id);
  }

  /** A window's Chromium window, opened first if it is still in limbo. */
  async function windowIdOf(win: Win) {
    if (win.id >= 0) return win.id;
    await (opening ??= (async () => {
      creating++;
      try {
        const window = (await chrome.windows.create({ focused: true }))!;
        win.id = window.id!;
        // A window opened for a tab, not one the browser began with: the last session's
        // windows aren't brought back over it later on (viewForNewWindow, ensureWin).
        lastSession = [];
        // Its new tab page keeps it open until the tab it was opened for is there.
        win.placeholder = window.tabs?.[0]?.id;
        wins.set(win.id, win);
        if (limbo === win) limbo = undefined;
        rememberViews();
      } finally {
        creating--;
        opening = undefined;
      }
    })());
    return win.id;
  }

  async function openChromeTab(id: string, active: boolean, win: Win) {
    const tab = store.state.tabs[id];
    // Closed in the meantime (its window went, say): nothing to open.
    if (!tab) return undefined;
    // The browser's own pages stay in the profile's partition, as Chromium opens them itself.
    const partition = isBrowserPage(tab.url) ? '' : partitionFor(id);
    creating++;
    try {
      const options = { windowId: await windowIdOf(win), url: tab.url === 'about:blank' ? undefined : addressForNewTab(tab.url), active };
      // A Space with separate cookies and logins: its own storage partition (patch 0034).
      const chromeId = partition
        ? await chrome.flechaPrivate.createTab({ ...options, partition })
        : (await chrome.tabs.create(options)).id!;
      live.set(id, chromeId);
      livePartition.set(id, partition);
      if (tab.muted) void chrome.tabs.update(chromeId, { muted: true });
      rememberLive();
      return chromeId;
    } finally {
      creating--;
    }
  }

  // ---- Spaces with separate cookies and logins, as the spike's sessions.ts ----------
  // Their tabs live in a storage partition of their own, named after the Space (patch 0034);
  // shared favorites and the other Spaces share the profile's. With favorites per Space, a
  // Space's own favorites are its tabs like any other, in its partition. A Chromium tab can't change partition,
  // so a tab whose Space changes partition (it moved, or its Space was isolated or joined the
  // rest again) is closed and reopens in the right one, as the spike destroys its view.

  const canIsolate = typeof chrome.flechaPrivate?.createTab === 'function';
  /** The partition a Flecha tab belongs in: its Space's id if that Space is isolated, else "". */
  function partitionFor(id: string) {
    const space = store.locate(id)?.space;
    return canIsolate && space?.isolated ? space.id : '';
  }
  /** The partition each open Chromium tab is in, by Flecha tab, once known. */
  const livePartition = new Map<string, string>();
  async function learnPartition(id: string, chromeId: number) {
    if (!canIsolate) return livePartition.set(id, '');
    const partition = await chrome.flechaPrivate.getTabPartition(chromeId).catch(() => undefined);
    if (partition !== undefined && live.get(id) === chromeId) livePartition.set(id, partition);
  }
  /**
   * Open tabs in another partition than their Space's. Never one showing a page of the browser
   * (Settings and the like): it has no place in a Space's partition, and Chromium opens it in
   * the profile's, so it stays in the tab it is in until it goes to a site.
   */
  const inWrongPartition = () =>
    [...live.keys()].filter((id) => {
      const tab = store.state.tabs[id];
      return tab && !isBrowserPage(tab.url) && livePartition.has(id) && livePartition.get(id) !== partitionFor(id);
    });
  /**
   * A tab a page opened is in that page's partition, which may not be its Space's (a favorite's
   * link, with an isolated Space showing): it then reopens there, at the address it was going to.
   */
  async function checkOpenedTab(id: string, chromeId: number) {
    await learnPartition(id, chromeId);
    if (!inWrongPartition().includes(id)) return;
    const tab = await chrome.tabs.get(chromeId).catch(() => undefined);
    const address = tab && url(tab);
    if (address && !isStartPage(tab) && store.state.tabs[id]?.url === 'about:blank') store.updateTab(id, { url: address, title: address });
    sync();
  }
  /**
   * Closes these tabs' Chromium tabs, which are in the wrong partition. Those on screen get
   * their new one first: closing the active tab first would have Chromium activate another,
   * which Flecha would take as you picking it.
   */
  async function reopenInPartition(ids: string[]) {
    const showing = (id: string) => winOf(store.views.find((view) => store.visibleTabIds(view).includes(id)));
    const old: number[] = [];
    for (const id of ids) {
      const chromeId = live.get(id);
      const win = showing(id);
      if (chromeId === undefined || !win) continue;
      live.delete(id);
      await openChromeTab(id, id === store.activeTabOf(win.view)?.id, win);
      old.push(chromeId);
    }
    for (const chromeId of old) {
      ours.add(chromeId);
      void chrome.tabs.remove(chromeId).catch(() => ours.delete(chromeId));
    }
    await unload(ids.filter((id) => !showing(id)));
  }
  // The tabs that were open before the background (re)started.
  // Not one asleep: it has no page to say, and is where it belongs when it wakes.
  const partitionsKnown = Promise.all([...live].map(([id, chromeId]) => (asleep.has(chromeId) ? undefined : learnPartition(id, chromeId))));

  /**
   * Closes the Chromium tabs of Flecha tabs that were closed or unloaded. Chromium closes a
   * window with its last tab, so when none would be left a blank placeholder takes its place
   * (Flecha shows its empty state over it), until a Flecha tab opens again.
   */
  async function unload(ids: string[]) {
    const pages = ids.flatMap((id) => (live.has(id) ? [[id, live.get(id)!] as const] : []));
    const closing = pages.map(([, chromeId]) => chromeId);
    for (const id of ids) {
      live.delete(id);
      livePartition.delete(id);
    }
    rememberLive();
    if (!closing.length) return;
    for (const win of wins.values()) {
      await keepOpen(win, closing);
      await stepOff(win, closing);
    }
    for (const [id, chromeId] of pages) void closePage(id, chromeId);
  }

  /**
   * Closes the page of a tab the sidebar has let go. A page may ask "Leave site?" first and be let
   * stay: it is still there, so its tab is again. Asked for as soon as the page hasn't gone, since
   * nothing tells of the answer; if it goes after all, it goes like any tab Chromium closes.
   */
  async function closePage(id: string, chromeId: number) {
    ours.add(chromeId);
    // It answers once the page has gone, so not while the page asks, nor when it stays.
    void chrome.tabs.remove(chromeId).catch(() => ours.delete(chromeId));
    await new Promise((resolve) => setTimeout(resolve, ASKS_AFTER));
    const tab = ours.has(chromeId) ? await chrome.tabs.get(chromeId).catch(() => undefined) : undefined;
    if (!tab || !ours.delete(chromeId)) return;
    if (live.has(id) || !store.comeBack(id)) return adoptTab(chromeId);
    live.set(id, chromeId);
    rememberLive();
    void learnPartition(id, chromeId);
    const win = wins.get(tab.windowId);
    if (win && tab.active) store.activate(win.view, id);
  }

  /** Gives a window its placeholder if `leaving`, tabs about to close or move away, are all it has. */
  async function keepOpen(win: Win, leaving: number[]) {
    if (win.id < 0 || win.placeholder !== undefined) return;
    const tabs = await chrome.tabs.query({ windowId: win.id });
    if (!tabs.length || tabs.some((t) => !leaving.includes(t.id!) && !isSnoozed(flechaIdFor(t.id!)))) return;
    creating++;
    try {
      win.placeholder = (await chrome.tabs.create({ windowId: win.id, active: true })).id;
    } finally {
      creating--;
    }
  }

  /**
   * A window goes to its next tab before the one it shows closes. Left to itself, Chromium
   * passes through a neighbour, and wakes it if it was asleep.
   */
  async function stepOff(win: Win, closing: number[]) {
    const next = live.get(store.activeTabOf(win.view)?.id ?? '');
    if (win.id < 0 || next === undefined || closing.includes(next)) return;
    const [shown] = await chrome.tabs.query({ windowId: win.id, active: true });
    if (shown?.id === undefined || !closing.includes(shown.id)) return;
    if ((await chrome.tabs.get(next).catch(() => undefined))?.windowId === win.id) await chrome.tabs.update(next, { active: true }).catch(() => undefined);
  }

  /** The placeholder goes once a real tab is showing. */
  function dropPlaceholder(win: Win) {
    if (win.placeholder === undefined) return;
    ours.add(win.placeholder);
    void chrome.tabs.remove(win.placeholder).catch(() => undefined);
    win.placeholder = undefined;
  }

  /**
   * Shows in every window the tab its view has active, opening its Chromium tab if it has
   * none yet, or moving it over from the window it was in.
   */
  let syncing = Promise.resolve();
  function sync() {
    syncing = syncing
      .then(async () => {
        await partitionsKnown;
        await unload([...live.keys()].filter((id) => !store.state.tabs[id] && !isSnoozed(id)));
        // Pages reopen in their Space's partition (separate cookies and logins).
        await reopenInPartition(inWrongPartition());
        // The window in front comes last: by then the windows it takes a tab from show another.
        const showing = new Set<Win>();
        for (const view of [...store.views].reverse()) {
          const win = winOf(view);
          // A window that closes while it is being shown mustn't keep the others waiting.
          if (win && !emptied(win)) await show(win, showing).catch((err) => console.warn('Flecha shell: showing a window failed', err));
        }
        for (const win of [...wins.values()]) if (emptied(win)) await closeEmptied(win);
        rememberViews();
        sendStateSoon();
      })
      .catch((err) => console.error('Flecha shell: sync failed', err));
  }
  /** A tab's own window (tearOff) whose tabs all closed or went to other windows. */
  const emptied = (win: Win) => win.id >= 0 && win.view.only?.length === 0;
  async function closeEmptied(win: Win) {
    const windowId = store.views.map(winOf).find((w) => w && w !== win && w.id >= 0 && !w.view.only)?.id;
    // Pages still in it that are another window's tabs now go on there.
    const pages = (await chrome.tabs.query({ windowId: win.id })).flatMap((t) => (t.id !== undefined && flechaIdFor(t.id) ? [t.id] : []));
    if (windowId !== undefined && pages.length) {
      // Chromium refuses for a moment while a tab is being dragged. Closing the window with a
      // page still in it would lose the page: it stays open then, and the next sync tries again.
      const move = () => chrome.tabs.move(pages, { windowId, index: -1 }).then(() => true, () => false);
      let moved = await move();
      for (let i = 0; i < 10 && !moved; i++) {
        await new Promise((r) => setTimeout(r, 100));
        moved = await move();
      }
      if (!moved) return console.warn('Flecha shell: moving a tab between windows failed');
    }
    // Chromium has closed it already if that was all it had.
    await chrome.windows.remove(win.id).catch(() => undefined);
  }
  /** Resolves once sync() has nothing left to do. */
  async function settled() {
    let last;
    do {
      last = syncing;
      await last;
    } while (last !== syncing);
  }

  /** Brings one window in line with its view. `showing`: the windows this is already being done for. */
  async function show(win: Win, showing: Set<Win>) {
    if (showing.has(win)) return;
    showing.add(win);
    try {
      const active = store.activeTabOf(win.view);
      if (!active) return await cover(win);
      // Both halves of a split are on screen, so both need a page.
      for (const id of store.visibleTabIds(win.view)) if (id !== active.id) await bring(id, win, false, showing);
      await bring(active.id, win, true, showing);
      await syncSplits(win);
      await chrome.tabs.update(live.get(active.id)!, { active: true }).catch(() => openChromeTab(active.id, true, win));
      await wakeShown(win, active.id);
      dropPlaceholder(win);
      await refreshNav(win);
    } finally {
      showing.delete(win);
    }
  }

  /**
   * A Flecha tab's page in `win`: opened there, or moved over from the window it is in. The
   * tab keeps its page as it is (a video goes on playing), which reopening it wouldn't.
   */
  async function bring(id: string, win: Win, active: boolean, showing: Set<Win>) {
    const chromeId = live.get(id);
    const tab = chromeId === undefined ? undefined : await chrome.tabs.get(chromeId).catch(() => undefined);
    if (chromeId === undefined || !tab) return void (await openChromeTab(id, active, win));
    const windowId = await windowIdOf(win);
    if (tab.windowId === windowId) return;
    const from = wins.get(tab.windowId);
    if (from) {
      // The window it leaves shows its own tab first: taken from under it, Chromium would
      // activate whichever tab is next, which Flecha would take as you picking it.
      if (tab.active) await show(from, showing);
      await keepOpen(from, [chromeId]);
    }
    // Chromium's split doesn't span windows: it is made again where its halves arrive.
    if (tab.splitViewId !== undefined && tab.splitViewId >= 0) {
      for (const half of await chrome.tabs.query({ windowId: tab.windowId })) if (half.splitViewId === tab.splitViewId) ourSplits.set(half.id!, 'unsplit');
      await chrome.tabs.unsplit(tab.splitViewId).catch(() => undefined);
    }
    await chrome.tabs.move(chromeId, { windowId, index: -1 }).catch(async (err) => {
      // It can't move: it opens again in the window that wants it.
      console.warn('Flecha shell: moving a tab between windows failed', err);
      await unload([id]);
      await openChromeTab(id, active, win);
    });
  }

  /**
   * A window whose view has no tab keeps showing what Chromium has active in it, unless that
   * is a tab another window shows now, or a snoozed one: then the empty state covers it, on a
   * placeholder.
   */
  async function cover(win: Win) {
    if (win.id < 0) return;
    const [shown] = await chrome.tabs.query({ windowId: win.id, active: true });
    const id = shown?.id !== undefined ? flechaIdFor(shown.id) : undefined;
    // A page no tab of the sidebar stands for, with nothing there to say what it is: it gets one.
    if (!id && shown?.id !== undefined && shown.id !== win.placeholder && !creating && !ours.has(shown.id) && isWebPage(url(shown))) return adoptTab(shown.id);
    if (!id || !(store.shownElsewhere(id, win.view) || isSnoozed(id))) return;
    const have = win.placeholder !== undefined ? await chrome.tabs.update(win.placeholder, { active: true }).catch(() => undefined) : undefined;
    if (have) return;
    creating++;
    try {
      win.placeholder = (await chrome.tabs.create({ windowId: win.id, active: true })).id;
    } finally {
      creating--;
    }
  }

  // ---- split view: the Store's splits as Chromium's own split view ---------------
  // Chromium shows both tabs of a split whenever either is active, which is how a Space's
  // split behaves in the Store too. Chromium places the halves by tab order.
  // TODO(chromium): the split ratio (store.splitRatio, the divider) has no extension API; a
  // native patch would apply it, and report drags of Chromium's own divider back.

  /** Split changes we asked Chromium for, by tab: their events are ours, not the user's. */
  const ourSplits = new Map<number, 'split' | 'unsplit'>();

  /** One window's splits: those of the Spaces whose two pages are both in it. */
  async function syncSplits(win: Win) {
    const tabs = await chrome.tabs.query({ windowId: win.id });
    const inWindow = new Set(tabs.map((t) => t.id));
    const wanted = new Map<string, [number, number]>();
    for (const space of store.state.spaces) {
      const pair = space.split?.map((id) => live.get(id));
      if (pair?.length === 2 && pair.every((c) => c !== undefined && inWindow.has(c))) wanted.set(pair.join(','), pair as [number, number]);
    }
    const splits = new Map<number, chrome.tabs.Tab[]>();
    for (const tab of tabs) {
      if (tab.splitViewId === undefined || tab.splitViewId < 0) continue;
      splits.set(tab.splitViewId, [...(splits.get(tab.splitViewId) ?? []), tab]);
    }
    const have = new Set<string>();
    for (const [splitId, members] of splits) {
      const key = members
        .sort((a, b) => a.index - b.index)
        .map((t) => t.id)
        .join(',');
      if (wanted.has(key)) have.add(key);
      else {
        for (const t of members) ourSplits.set(t.id!, 'unsplit');
        await chrome.tabs.unsplit(splitId).catch(() => undefined);
      }
    }
    for (const [key, [left, right]] of wanted) {
      if (have.has(key)) continue;
      ourSplits.set(left, 'split');
      ourSplits.set(right, 'split');
      // Split tabs must be next to each other, left first.
      await chrome.tabs.move(left, { index: -1 }).catch(() => undefined);
      await chrome.tabs.move(right, { index: -1 }).catch(() => undefined);
      await chrome.tabs.createSplit([left, right]).catch((err) => {
        ourSplits.delete(left);
        ourSplits.delete(right);
        console.warn('Flecha shell: split failed', err);
      });
    }
  }

  /** A split made or ended in Chromium itself (its split menu, the close button) goes to the Store. */
  async function splitChanged(chromeId: number, splitViewId: number) {
    const ours = ourSplits.get(chromeId);
    if (ours && ours === (splitViewId < 0 ? 'unsplit' : 'split')) return void ourSplits.delete(chromeId);
    const id = flechaIdFor(chromeId);
    const win = wins.get((await chrome.tabs.get(chromeId).catch(() => undefined))?.windowId ?? -1);
    if (!id || !win) return;
    const space = store.activeSpaceOf(win.view);
    if (splitViewId < 0) {
      if (space.split?.includes(id)) exitSplit(win);
      return;
    }
    const members = (await chrome.tabs.query({ windowId: win.id }))
      .filter((t) => t.splitViewId === splitViewId)
      .sort((a, b) => a.index - b.index)
      .map((t) => flechaIdFor(t.id!));
    const active = store.activeTabIdIn(win.view, space);
    if (members.length !== 2 || !members.every(Boolean) || !active || !members.includes(active)) return;
    if (space.split && members.every((m) => space.split!.includes(m!))) return;
    const other = members.find((m) => m !== active)!;
    store.splitWith(win.view, other, members[0] === other ? 'left' : 'right');
  }

  function exitSplit(win = here()) {
    const mirror = store.unsplit(win.view);
    if (mirror) {
      store.closeTab(mirror);
      void unload([mirror]);
    }
  }

  /** A tab dropped on the page: show it beside the page, on the side it was dropped. */
  function dropToSplit(tabId: string, side: 'left' | 'right') {
    const win = here();
    const { view } = win;
    win.frame.tabDragging = false;
    sendFrame(win);
    const space = store.activeSpaceOf(view);
    const active = store.activeTabIdIn(view, space);
    // One half of the split dropped on the other side: they trade places.
    if (space.split?.includes(tabId) && space.splitMode !== 'responsive') {
      if (space.split[side === 'left' ? 0 : 1] !== tabId) store.swapSplit(view);
      return store.activate(view, tabId);
    }
    if (!active || active === tabId) return store.activate(view, tabId);
    // A responsive mirror only exists for its split; it goes away when something else takes its place.
    if (space.splitMode === 'responsive') exitSplit(win);
    store.splitWith(view, tabId, side);
  }

  // ---- tabs asleep (lib/tabSleep.ts) ----------------------------------------------
  // A tab asleep is Chromium's own discarded tab: its memory is freed, and its place, Back
  // history, scroll and most of what was typed are kept for when it loads again. unload()
  // keeps none of that. Chromium puts another tab in its place, with an id of its own (replaced).

  /** Notes which tabs just left the screen: a tab has been idle since then, not since it was picked. */
  function noteOnScreen() {
    const now = new Set(store.views.flatMap((view) => store.visibleTabIds(view)));
    const left = [...onScreen].filter((id) => !now.has(id));
    onScreen = now;
    if (left.length) noteUse(...left);
  }
  function noteUse(...ids: string[]) {
    for (const id of ids) used.set(id, Date.now());
    for (const id of used.keys()) if (!store.state.tabs[id]) used.delete(id);
    void chrome.storage.session.set({ [sessionKey(USED_KEY)]: Object.fromEntries(used) });
  }
  noteOnScreen();
  store.onChange(noteOnScreen);

  /** Tabs with DevTools, a coding agent or one of Flecha's own features attached. */
  const heldTabs = async () => new Set((await chrome.debugger.getTargets()).flatMap((t) => (t.attached && t.tabId !== undefined ? [t.tabId] : [])));

  /** Puts a tab to sleep, unless something keeps it awake, which it then answers. `asked`: you picked "Put to Sleep". */
  async function sleepTab(id: string, held: Set<number>, asked = false): Promise<AwakeReason | undefined> {
    const chromeId = live.get(id);
    if (chromeId === undefined || asleep.has(chromeId)) return undefined;
    const rules = { now: Date.now(), after: store.state.sleepAfterHours ?? SLEEP_AFTER_HOURS, neverSites: store.state.neverSleepSites ?? [], asked };
    const awake = async () => {
      const [tab, open] = [store.state.tabs[id], await chrome.tabs.get(chromeId).catch(() => undefined)];
      if (!tab || !open || live.get(id) !== chromeId) return 'page';
      return tabAwake(
        {
          url: tab.url,
          shown: open.active || onScreen.has(id) || store.state.spaces.some((s) => s.split?.includes(id)),
          audible: !!open.audible,
          held: held.has(chromeId),
          isolated: !!partitionFor(id) || !!livePartition.get(id),
          kept: open.autoDiscardable === false,
          local: isDevUrl(tab.url),
          lastUsed: Math.max(tab.lastActive, used.get(id) ?? 0),
        },
        rules,
      );
    };
    const usedAt = used.get(id);
    const first = await awake();
    if (first) return first;
    const page = await pageUse(chromeId, store.state.tabs[id].url);
    const reason = pageAwake(page, rules);
    // In use until now: no need to ask it again in five minutes, which takes the page some work.
    if (reason === 'capturing') noteUse(id);
    if (reason) return reason;
    // Asked again: it may have been picked or sent elsewhere while its page answered.
    let now: AwakeReason | undefined;
    const slept = await discard(id, async () => !(now = used.get(id) === usedAt ? await awake() : 'recent'));
    if (slept) store.updateTab(id, { scroll: page?.scroll });
    return now;
  }

  /**
   * Discards a tab's page, if `may` still says so. In turn with sync(), which would open the
   * tab again if it looked for it halfway. Resolves with whether it is asleep.
   *
   * Never one in a Space's own partition: the empty tab Chromium puts in its place is made in the
   * profile's, and nothing says the page's first request wouldn't go out with those cookies.
   */
  function discard(id: string, may: () => Promise<boolean>): Promise<boolean> {
    let slept = false;
    syncing = syncing
      .then(async () => {
        const chromeId = live.get(id);
        if (chromeId === undefined || !(await may())) return;
        // Asked of Chromium, since a snoozed tab is in no Space. If it can't say, the tab is left alone.
        livePartition.delete(id);
        await learnPartition(id, chromeId);
        if (partitionFor(id) || livePartition.get(id) !== '') return;
        const tab = await chrome.tabs.discard(chromeId).catch(() => undefined);
        if (tab?.id === undefined) return;
        replaced(tab.id, chromeId);
        noteAsleep(tab.id, true);
        slept = true;
      })
      .catch((err) => console.error('Flecha shell: putting a tab to sleep failed', err));
    return syncing.then(() => slept);
  }

  async function sleepIdle() {
    if (!(store.state.sleepAfterHours ?? SLEEP_AFTER_HOURS)) return;
    const held = await heldTabs();
    for (const id of [...live.keys()]) await sleepTab(id, held).catch((err) => console.warn('Flecha shell: putting a tab to sleep failed', err));
  }

  /** A discarded tab is a new Chromium tab in the old one's place. Chromium discards some by itself, when memory is short. */
  function replaced(chromeId: number, was: number) {
    const windowId = tabWindows.get(was);
    if (windowId !== undefined) tabWindows.set(chromeId, windowId);
    tabWindows.delete(was);
    const id = flechaIdFor(was);
    if (!id) return;
    // Its partition stays the one it was in: it comes back there.
    live.set(id, chromeId);
    rememberLive();
  }

  /** Chromium says of a tab with every change whether it is asleep. */
  function noteAsleep(chromeId: number, sleeping: boolean) {
    if (asleep.has(chromeId) === sleeping) return;
    if (sleeping) asleep.add(chromeId);
    else {
      asleep.delete(chromeId);
      waking.add(chromeId);
    }
    sendStateSoon();
  }

  /**
   * A page that slept goes back to where it was scrolled. Chromium does it for a tab it wakes
   * itself, not for one that was reloaded (wake) or opened anew, after a restart say.
   */
  function restoreScroll(chromeId: number, url: string) {
    const id = flechaIdFor(chromeId);
    const scroll = id && store.state.tabs[id]?.scroll;
    if (!id || !scroll) return;
    store.updateTab(id, { scroll: undefined });
    if (scroll.url === url) void scrollPage(chromeId, scroll);
  }

  /** Loads a tab again without showing it, or where Chromium wouldn't by itself. It keeps its Back history. */
  async function wake(id: string): Promise<boolean> {
    const chromeId = live.get(id);
    if (chromeId === undefined || !asleep.has(chromeId)) return false;
    noteAsleep(chromeId, false);
    return chrome.tabs.reload(chromeId).then(() => true, () => false);
  }

  /** Resolves once a tab that is waking has its page, or after a while: an agent asks it things right away. */
  async function loaded(chromeId: number) {
    for (const until = Date.now() + 8000; Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
      if ((await chrome.tabs.get(chromeId).catch(() => undefined))?.status === 'complete') return;
    }
  }

  /**
   * Chromium wakes a tab by itself as it becomes the active one of the window with the focus;
   * not another window's, nor a split's other half. What it leaves asleep on screen is woken
   * here. It is asked, since which window has the focus isn't always what it says.
   */
  async function wakeShown(win: Win, activeId: string) {
    for (const id of store.visibleTabIds(win.view)) {
      const sleeps = async () => !!(await chrome.tabs.get(live.get(id) ?? -1).catch(() => undefined))?.discarded;
      if (!asleep.has(live.get(id) ?? -1) || !(await sleeps())) continue;
      if (id === activeId) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (!(await sleeps())) continue;
      }
      await wake(id);
    }
  }

  /**
   * Takes an open tab to another address. In a Space with cookies of its own, a tab that is
   * asleep or still waking has no page in the Space's partition yet: Chromium would load the
   * address with the profile's cookies, so sync() opens the tab again there instead. An address
   * that can't open yet waits on Flecha's own page (connection.ts); the tab keeps the address.
   */
  async function goTo(id: string, address: string) {
    noteUse(id);
    // Being put to sleep right now, it is about to be another Chromium tab.
    await syncing;
    const chromeId = live.get(id);
    if (chromeId === undefined) return store.updateTab(id, { url: address, title: address });
    if (partitionFor(id) && store.state.tabs[id].url !== 'about:blank' && !isBrowserPage(store.state.tabs[id].url)) {
      await learnPartition(id, chromeId);
      if (inWrongPartition().includes(id)) {
        store.updateTab(id, { url: address, title: address });
        return sync();
      }
    }
    return navigateTab(chromeId, addressFor(address, chromeId));
  }

  /** A tab dropped outside its window: a new window has it, page and all, as its only tab, where it was dropped. */
  async function tearOff(tabId: string, x: number, y: number) {
    const from = here();
    if (!store.state.tabs[tabId]) return;
    // One half of a split goes alone. A responsive mirror ends with its split: nothing to show.
    if (store.activeSpaceOf(from.view).split?.includes(tabId)) exitSplit(from);
    if (!store.state.tabs[tabId]) return;
    // Already alone in its window: that window goes there.
    if (from.view.only?.length === 1) return placeWindow(from.id, x, y);
    await opening;
    const win = makeWin(-1, store.createView({ from: from.view }));
    const id = await windowIdOf(win);
    await placeWindow(id, x, y);
    if (wins.get(id) === win) store.tearOff(win.view, tabId);
  }

  /** Puts a window where a tab was dropped. */
  async function placeWindow(id: number, x: number, y: number) {
    // The source may be maximized, and the new window with it.
    const [size, screens] = await Promise.all([chrome.windows.update(id, { state: 'normal' }), chrome.system.display.getInfo()]);
    const { width = 0, height = 0 } = size ?? {};
    const place = dropPlace(x, y, { width, height }, screens.map((s) => s.workArea));
    if (place) await chrome.windows.update(id, place).catch((err) => console.warn('Flecha shell: placing a window failed', err));
  }

  async function refreshNav(win: Win) {
    const asked = ++win.navAsked;
    const chromeId = activeChromeId(win);
    const [zoom, history] =
      chromeId === undefined
        ? [1, { canGoBack: false, canGoForward: false }]
        : await Promise.all([chrome.tabs.getZoom(chromeId).catch(() => 1), tabHistory(chromeId)]);
    // A later ask, for another tab or page, has the answer that counts.
    if (asked === win.navAsked) win.nav = { ...history, zoom: Math.round(zoom * 100) };
  }

  let stateTimer: ReturnType<typeof setTimeout> | undefined;
  const sendStateSoon = () => {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(sendState, 16);
  };
  // Icons for tabs that haven't loaded their own yet.
  const wantFavicons = () => void favicons.want(Object.values(store.state.tabs).filter((t) => !t.favicon).map((t) => t.url));
  store.onChange(() => {
    sync();
    sendStateSoon();
    wantFavicons();
  });

  // ---- Chromium → Flecha ----------------------------------------------------

  /**
   * The window a tab for `spaceId` lands in: `win` if it shows that Space or no window does,
   * else a window that already shows it, which then comes to the front.
   */
  function landingWin(win: Win, spaceId: string | undefined) {
    if (!spaceId || win.view.activeSpaceId === spaceId) return win;
    const there = store.views.map(winOf).find((w) => w?.view.activeSpaceId === spaceId && !w.view.only);
    if (!there) return win;
    if (there.id >= 0) void chrome.windows.update(there.id, { focused: true }).catch(() => undefined);
    return there;
  }

  async function onCreated(tab: chrome.tabs.Tab) {
    const known = () => creating || workTabs.has(tab.id!) || flechaIdFor(tab.id!) || isPlaceholder(tab.id) || isShellPage(tab);
    if (known()) return;
    // A Flechinha's page isn't one of Flecha's tabs. Asked of the browser: a new Flechinha's
    // first tab arrives before openFlechinha() has told us its window.
    if (await isFlechinhaWindow(tab.windowId)) return;
    const win = await ensureWin(tab.windowId);
    if (known()) return;
    const opener = tab.openerTabId !== undefined ? flechaIdFor(tab.openerTabId) : undefined;
    // A link from another app (no page opened it): Air Traffic Control may send it to a Space.
    const spaceId = opener === undefined ? linkRuleSpace(store.state.linkRules, url(tab)) : undefined;
    // In a popup it stays in the popup: no window shows it until you pick it in the sidebar.
    const added = win
      ? addTab(landingWin(win, tab.active ? spaceId : undefined).view, url(tab), { activate: tab.active, afterTabId: opener, spaceId })
      : addTab(focused().view, url(tab), { activate: false, afterTabId: opener });
    live.set(added.id, tab.id!);
    rememberLive();
    // Opened from a page, it is in that page's partition, which may not be its Space's.
    void checkOpenedTab(added.id, tab.id!);
  }

  function onUpdated(chromeId: number, info: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
    const id = flechaIdFor(chromeId);
    if (!id) return;
    noteAsleep(chromeId, tab.discarded);
    // Its page is back, so it says again which partition it is in.
    if (info.status === 'complete' && waking.delete(chromeId)) void (isSnoozed(id) ? putAway(id) : checkOpenedTab(id, chromeId));
    const patch: Parameters<Store['updateTab']>[1] = {};
    // Chromium's new tab page is Flecha's empty state: the tab is still a blank one.
    // A page held back until the connection is there keeps its own address.
    if (info.url) patch.url = isStartPage({ url: info.url } as chrome.tabs.Tab) ? 'about:blank' : (heldAddress(info.url) ?? info.url);
    // A blank tab keeps its "New Tab" name: the new tab page's own title and icon aren't its.
    const blank = (patch.url ?? store.state.tabs[id]?.url) === 'about:blank';
    if (info.title && !blank) patch.title = info.title;
    // Going back to a page Chromium had kept says nothing of its title, and a page can be quicker than its tab here.
    else if (info.status === 'complete' && tab.title && !blank) patch.title = tab.title;
    if (blank) patch.title = 'New Tab';
    if (info.favIconUrl && !blank) patch.favicon = info.favIconUrl;
    if (blank) patch.favicon = undefined;
    if (info.status) patch.loading = info.status === 'loading';
    if (info.audible !== undefined) {
      patch.audible = info.audible;
      // The media card follows the last tab that played; pausing keeps it, so it can play again.
      if (info.audible) media = { tabId: id, playing: true };
      else if (media?.tabId === id) media = { tabId: id, playing: false };
      // Heard until now, it was in use until now.
      if (!info.audible) noteUse(id);
    }
    if (info.mutedInfo) patch.muted = info.mutedInfo.muted;
    store.updateTab(id, patch);
    // A new address is a new place in the tab's history, also without a load (pushState).
    const win = wins.get(tab.windowId);
    if ((info.status === 'complete' || info.url) && tab.active && win) void refreshNav(win).then(sendState);
    if (info.splitViewId !== undefined) void splitChanged(chromeId, info.splitViewId);
  }

  /**
   * Chromium showed another tab in a window: one a page opened or focused, or the next one
   * after the active tab closed. sync() activates and moves tabs too, so what counts is what
   * the window still shows once it is done.
   */
  async function onActivated({ tabId, windowId }: { tabId: number; windowId: number }) {
    await settled();
    const win = await ensureWin(windowId);
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!win || !tab?.active || tab.windowId !== windowId) return;
    const id = flechaIdFor(tabId);
    if (!id || store.activeTabOf(win.view)?.id === id) return;
    // A snoozed tab was next in Chromium's own order: it goes back out of sight.
    if (isSnoozed(id)) {
      sync();
      return putAway(id);
    }
    // Another window's tab, on its way there: this window gets its own back.
    if (store.shownElsewhere(id, win.view)) return sync();
    store.activate(win.view, id);
  }

  function onRemoved(chromeId: number, info: { windowId: number; isWindowClosing: boolean }) {
    asleep.delete(chromeId);
    waking.delete(chromeId);
    if (ours.delete(chromeId)) return;
    if (workTabs.delete(chromeId)) return void rememberWork();
    for (const win of wins.values()) if (win.placeholder === chromeId) win.placeholder = undefined;
    const id = flechaIdFor(chromeId);
    // One of Flecha's windows closed with the tab in it: no view shows its tabs any more. The
    // first of its tabs forgets the window; the others went with it all the same.
    const withWindow = closed.wentWithWindow(info, wins.has(info.windowId));
    if (withWindow) closeWin(info.windowId);
    if (!id) return;
    live.delete(id);
    livePartition.delete(id);
    rememberLive();
    // A tab that went with its window stays in the sidebar, to open again: closing a window
    // isn't closing each of its tabs. A blank one has nothing to come back to, and a popup's
    // page was only ever the popup's.
    if (!withWindow || store.state.tabs[id]?.url === 'about:blank') store.closeTab(id);
    else sendStateSoon();
    // Saved at once: with Flecha's last window the background may go before the usual save.
    if (withWindow) store.saveNow();
  }

  // ---- commands from Flecha pages -------------------------------------------

  const activeChromeId = (win = here()) => {
    const tab = store.activeTabOf(win.view);
    return tab ? live.get(tab.id) : undefined;
  };
  const onActive = (fn: (chromeId: number) => unknown) => () => {
    const chromeId = activeChromeId();
    if (chromeId !== undefined) void fn(chromeId);
  };
  const openTab = (input: string, activate = true, view = here().view) =>
    addTab(view, resolveInput(input, store.state.searchEngine), {
      activate,
      afterTabId: activate ? undefined : store.activeTabOf(view)?.id,
    });

  /** A page from a Flechinha becomes an active Today tab: in the Space of the window it is in now, or in `spaceId`'s. */
  function adoptTab(chromeId: number, spaceId?: string) {
    void chrome.tabs.get(chromeId).then(async (tab) => {
      const win = (await ensureWin(tab.windowId)) ?? focused();
      if (flechaIdFor(chromeId)) return;
      const id = addTab(landingWin(win, spaceId).view, url(tab), { activate: true, spaceId }).id;
      live.set(id, chromeId);
      rememberLive();
      void checkOpenedTab(id, chromeId);
    });
  }

  // Air Traffic Control for links from other apps that open in a Flechinha: the first page a
  // Flechinha loads goes to its rule's Space instead, as Arc sends it past Little Arc.
  const flechinhasSeen = new Set<number>();
  chrome.windows.onRemoved.addListener((id) => flechinhasSeen.delete(id));
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url: address }) => {
    if (frameId !== 0 || incognito || !store.state.linkRules?.length) return;
    void chrome.tabs.get(tabId).then(
      async (tab) => {
        if (flechinhasSeen.has(tab.windowId) || !(await isFlechinhaWindow(tab.windowId))) return;
        flechinhasSeen.add(tab.windowId);
        const spaceId = linkRuleSpace(store.state.linkRules, address);
        if (!spaceId || typeof chrome.flechaPrivate?.openInFlecha !== 'function') return;
        adoptTab(await chrome.flechaPrivate.openInFlecha(tab.windowId), spaceId);
        // Moved this early, the emptied Flechinha can stay behind as a blank window.
        void chrome.windows.remove(tab.windowId).catch(() => undefined);
      },
      () => undefined,
    );
  });

  // ---- context menus, as the Electron spike's tabMenu / spaceMenu ----------------
  // Built here, where the Store is; the page that asked draws them (windowUi.ts).

  const SEPARATOR = { separator: true } as const;
  const does = (name: string, ...args: unknown[]): MenuRun => ({ cmd: name, args });

  function tabMenu(tabId: string): MenuEntry<MenuRun>[] | undefined {
    const tab = store.state.tabs[tabId];
    const zone = store.locate(tabId)?.zone;
    if (!tab || !zone) return undefined;
    const { view } = here();
    const space = store.activeSpaceOf(view);
    const active = store.activeTabIdIn(view, space);
    const split: MenuEntry<MenuRun>[] = [];
    if (space.split?.includes(tabId)) {
      if (space.splitMode !== 'responsive') split.push({ label: 'Swap Sides', run: does('swapSplit') });
      split.push({ label: 'Exit Split View', run: does('exitSplit') });
    }
    else if (active && active !== tabId) split.push({ label: 'Open in Split View', run: does('splitWith', tabId) });
    const name = tab.customTitle ?? tab.title;
    const otherSpaces = store.state.spaces.filter((s) => s.id !== store.locate(tabId)?.space?.id);
    const tabSpace = store.locate(tabId)?.space ?? space;
    const drifted = !!tab.homeUrl && tab.homeUrl !== tab.url;
    const tailscale = tailscaleIn({ spaceId: store.locate(tabId)?.space?.id, chromeId: live.get(tabId) });
    const chosen = here().selected.includes(tabId) ? here().selected : [];
    return [
      ...(chosen.length > 1 ? [{ label: 'Compare with AI', enabled: chosen.length <= MAX_PAGES, run: does('compareTabs', chosen) }, SEPARATOR] : []),
      ...split,
      ...(split.length ? [SEPARATOR] : []),
      { label: 'Copy Link', run: { copy: copyable(tab.url), message: 'Link copied' } },
      { label: 'Copy as Markdown Link', run: { copy: `[${name}](${copyable(tab.url)})`, message: 'Markdown link copied' } },
      { label: 'Rename…', run: { rename: tabId } },
      ...(zone === 'pinned'
        ? [
            { label: 'Change Icon…', run: { rename: `tabicon:${tabId}` } },
            ...(tab.emoji ? [{ label: 'Remove Icon', run: does('setTabEmoji', tabId, '') }] : []),
          ]
        : []),
      { label: 'Duplicate', run: does('newTab', tab.url) },
      // A Flechinha window of its own; the window code lives in another shell module.
      { label: 'Open in Flechinha', run: does('openFlechinha', tab.url, tabId) },
      SEPARATOR,
      // An incognito window has just its tabs: nothing to pin, no other Space.
      ...(incognito
        ? []
        : [
            { label: zone === 'today' ? 'Pin Tab' : 'Unpin Tab', run: does('togglePin', tabId) },
            // The pin and its address, together. Both address items stay in view on a tab that
            // has one, greyed out while the tab is at it, so the menu keeps its shape.
            ...(tab.homeUrl
              ? [
                  { label: 'Go Back to Pinned URL', enabled: drifted, run: does('goHome', tabId) },
                  { label: 'Set Pinned URL to Current Page', enabled: drifted, run: does('setHome', tabId) },
                ]
              : []),
            SEPARATOR,
            { label: 'Move to New Folder', enabled: zone !== 'favorites', run: does('moveToNewFolder', tabId) },
            ...(zone !== 'favorites' && folderChoices(tabSpace).length
              ? [{ label: 'Move to Folder', submenu: folderChoices(tabSpace).map((f) => ({ label: f.label, run: does('moveToFolder', tabId, f.id) })) }]
              : []),
            { label: zone === 'favorites' ? 'Remove from Favorites' : 'Add to Favorites', run: does('toggleFavorite', tabId) },
            {
              label: 'Move to Space',
              // A shared favorite is in every Space already; a Space's own one can move.
              enabled: (zone !== 'favorites' || !!store.state.favoritesPerSpace) && otherSpaces.length > 0,
              submenu: otherSpaces.map((s) => ({ ...spaceMenuLabel(s, store.state.monochromeIcons), run: does('moveToSpace', tabId, s.id) })),
            },
            SEPARATOR,
          ]),
      { label: 'Reload', enabled: live.has(tabId), run: does('reloadTab', tabId) },
      { label: tab.muted ? 'Unmute Tab' : 'Mute Tab', run: does('toggleMute', tabId) },
      // Its Space's says it already.
      ...(tailscale ? [{ label: 'Tailscale in This Tab', checked: tailscale.space || tailscale.tab, enabled: live.has(tabId) && !tailscale.space, run: does('setTailscaleInTab', tabId, !tailscale.tab) }] : []),
      { label: 'Put to Sleep', enabled: live.has(tabId) && !asleep.has(live.get(tabId)!) && !onScreen.has(tabId), run: does('sleepTab', tabId) },
      ...(siteOf(tab.url) && !incognito
        ? [{ label: 'Never Put This Site to Sleep', checked: !!store.state.neverSleepSites?.includes(siteOf(tab.url)!), run: does('toggleSiteSleep', tabId) }]
        : []),
      SEPARATOR,
      // An incognito window forgets its tabs: none could come back.
      ...(incognito
        ? []
        : [
            {
              label: 'Snooze',
              enabled: tab.url !== 'about:blank',
              submenu: [
                ...snoozeChoices().map(({ label, at }) => ({ label: `${label} · ${momentLabel(at)}`, run: does('snoozeTab', tabId, at) })),
                SEPARATOR,
                { label: 'Pick a Date and Time…', run: { snooze: tabId } },
              ],
            },
          ]),
      { label: zone === 'today' ? 'Close Tab' : 'Unload Tab', run: does('close', tabId) },
      ...(zone === 'today'
        ? [
            { label: 'Close Tabs Below', run: does('closeTabs', tabId, 'below') },
            { label: 'Close Other Tabs', run: does('closeTabs', tabId, 'others') },
          ]
        : []),
    ];
  }

  function spaceMenu(spaceId: string): MenuEntry<MenuRun>[] | undefined {
    const space = store.state.spaces.find((s) => s.id === spaceId);
    if (!space || incognito) return undefined;
    const tailscale = tailscaleIn({ spaceId });
    return [
      { label: 'Edit Space…', run: does('editSpace', spaceId) },
      { label: 'New Folder', run: does('newFolder') },
      { label: 'Reset Pinned Tabs', run: does('resetSpaceTabs', spaceId) },
      SEPARATOR,
      { label: 'Separate Cookies and Logins', checked: !!space.isolated, run: does('setSpaceIsolated', spaceId, !space.isolated) },
      ...(space.isolated && canIsolate ? [{ label: 'Clear Cookies and Site Data…', run: { clearSpaceData: spaceId } }] : []),
      ...(tailscale ? [{ label: 'Tailscale in This Space', checked: tailscale.space, run: does('setTailscaleInSpace', spaceId, !tailscale.space) }] : []),
      SEPARATOR,
      { label: 'Delete Space…', enabled: store.state.spaces.length > 1, run: { deleteSpace: spaceId } },
    ];
  }

  /** A Space's folders, nested ones as "Docs › Reading", for "Move to Folder". */
  function folderChoices(space: { pinned: PinnedNode[] }) {
    const out: Array<{ id: string; label: string }> = [];
    const walk = (nodes: PinnedNode[], path: string) => {
      for (const n of nodes) {
        if (n.kind !== 'folder') continue;
        const label = `${path}${n.emoji ? `${n.emoji} ` : ''}${n.name}`;
        out.push({ id: n.id, label });
        walk(n.children, `${label} › `);
      }
    };
    walk(space.pinned, '');
    return out.slice(0, 40);
  }

  /** Right-clicking the key: the other places a password can come from. */
  function passwordMenu(): MenuEntry<MenuRun>[] {
    return [
      { label: 'Fill Password', run: does('fillPassword') },
      ...(IS_MAC ? [{ label: 'Fill from Apple Passwords', run: does('applePasswords') }, { label: 'Open Apple Passwords', run: does('openApplePasswords') }] : []),
      SEPARATOR,
      { label: 'Suggest a Strong Password', run: does('suggestPassword') },
      { label: 'Passwords for This Site', run: does('sitePasswords') },
    ];
  }

  /** The menu of the folder with a coding agent's tabs. */
  function agentFolderMenu(sessionId: string): MenuEntry<MenuRun>[] | undefined {
    const session = nativeHost?.sessions.about(sessionId);
    if (!session) return undefined;
    const links = session.tabs.map((t) => t.url).filter(Boolean);
    return [
      { label: session.place, enabled: false, run: does('toggleAgentFolder', sessionId) },
      SEPARATOR,
      { label: 'Show What It Did', run: does('openSettings', `agents/${encodeURIComponent(sessionId)}`) },
      { label: session.blocked ? 'Unblock This Session' : 'Block This Session', run: does('agents:block', sessionId, !session.blocked) },
      // Every agent has the same token: one that hides gets past a block, but not past a new token.
      ...(session.blocked ? [{ label: 'New Token in Settings…', run: does('openSettings', 'agents') }] : []),
      SEPARATOR,
      { label: 'Copy Links', enabled: links.length > 0, run: { copy: links.join('\n'), message: links.length === 1 ? 'Link copied' : `${links.length} links copied` } },
      { label: 'Close the Tabs It Opened', enabled: session.tabs.some((t) => t.opened), run: does('agents:close-tabs', sessionId) },
    ];
  }

  function folderMenu(folderId: string): MenuEntry<MenuRun>[] | undefined {
    if (incognito) return undefined;
    const space = store.activeSpaceOf(here().view);
    const folder = findFolder(space.pinned, folderId);
    if (!folder) return undefined;
    const tabs = pinnedTabIds(folder.children)
      .map((id) => store.state.tabs[id])
      .filter(Boolean);
    const links = tabs.map((t) => copyable(t.url));
    const markdown = tabs.map((t) => `- [${t.customTitle ?? t.title}](${copyable(t.url)})`);
    const otherSpaces = store.state.spaces.filter((s) => s.id !== space.id);
    return [
      { label: 'Rename…', run: { rename: folderId } },
      { label: 'Change Icon…', run: { rename: `icon:${folderId}` } },
      ...(folder.emoji ? [{ label: 'Remove Icon', run: does('setFolderEmoji', folderId, '') }] : []),
      { label: 'New Folder Inside', run: does('newFolderIn', folderId) },
      { label: folder.open ? 'Collapse' : 'Expand', run: does('toggleFolder', folderId) },
      {
        label: 'Move to Space',
        enabled: otherSpaces.length > 0,
        submenu: otherSpaces.map((s) => ({ ...spaceMenuLabel(s, store.state.monochromeIcons), run: does('moveFolderToSpace', folderId, s.id) })),
      },
      SEPARATOR,
      { label: 'Copy Links', enabled: links.length > 0, run: { copy: links.join('\n'), message: tn('Link copied', '{n} links copied', links.length) } },
      { label: 'Copy as Markdown List', enabled: links.length > 0, run: { copy: markdown.join('\n'), message: 'Markdown list copied' } },
      { label: 'Close Its Tabs', enabled: tabs.some((t) => live.has(t.id)), run: does('unloadFolder', folderId) },
      SEPARATOR,
      { label: 'Ungroup', run: does('deleteFolder', folderId, true) },
      { label: 'Delete Folder and Tabs…', enabled: links.length > 0, run: { deleteFolder: folderId } },
    ];
  }

  /** Opens the sidebar's Space editor (name, emoji, colour), in that Space. */
  function editSpace(spaceId: string, win = here()) {
    if (win.view.activeSpaceId !== spaceId) store.switchSpace(win.view, spaceId);
    toWindow(win.id, 'edit-space', spaceId);
  }

  function toggleMute(tabId: string) {
    const tab = store.state.tabs[tabId];
    if (!tab) return;
    const chromeId = live.get(tabId);
    // An unloaded tab remembers it, and opens muted.
    if (chromeId === undefined) store.updateTab(tabId, { muted: !tab.muted });
    else void chrome.tabs.update(chromeId, { muted: !tab.muted });
  }

  // ---- snoozed tabs (lib/snooze.ts) -------------------------------------------------
  // They are kept in the Store, so they outlive the session and go with exported Spaces. One
  // alarm is set for the next one due; the browser rings it late if the computer was asleep.

  function snoozeTab(tabId: string, wakeAt: number) {
    const win = here();
    if (!(wakeAt > Date.now())) return flash(win, 'That time has passed');
    const space = store.activeSpaceOf(win.view);
    // The phone mirror beside it has no life of its own.
    if (space.splitMode === 'responsive' && space.split?.includes(tabId)) exitSplit(win);
    const item = store.snoozeTab(win.view, tabId, wakeAt);
    if (!item) return;
    const chromeId = live.get(tabId);
    if (chromeId !== undefined && item.id !== tabId) {
      // A pinned tab's page goes with the snoozed tab: the pin opens its own again.
      live.delete(tabId);
      live.set(item.id, chromeId);
      const partition = livePartition.get(tabId);
      livePartition.delete(tabId);
      if (partition !== undefined) livePartition.set(item.id, partition);
      rememberLive();
    }
    void putAway(item.id);
    flash(win, `Snoozed until ${momentLabel(wakeAt)}`);
  }

  /**
   * A snoozed tab keeps its Chromium tab, asleep: it costs next to nothing, shows nowhere, and
   * has what closing it would lose, Back history first. It goes with its window or the session;
   * the address and where the page was scrolled are kept for then.
   */
  async function putAway(id: string) {
    const chromeId = live.get(id);
    if (chromeId === undefined || asleep.has(chromeId)) return;
    if (!store.state.snoozed?.find((s) => s.id === id)?.scroll) {
      const scroll = await pageScroll(chromeId);
      if (scroll) store.setSnoozedScroll(id, scroll);
    }
    // The window that showed it shows something else by then; a popup doesn't, and closes.
    await settled();
    await discard(id, async () => isSnoozed(id) && !(await chrome.tabs.get(live.get(id)!).catch(() => undefined))?.active);
    // Not asleep: it closes, and opens again from its address.
    if (isSnoozed(id) && !asleep.has(live.get(id) ?? -1)) await unload([id]);
  }

  function wakeSnoozed() {
    const back = store.wakeSnoozed();
    if (back.length) flash(focused(), back.length === 1 ? 'A snoozed tab is back' : `${back.length} snoozed tabs are back`);
    snoozeAlarm = undefined;
    setSnoozeAlarm();
  }

  let snoozeAlarm: number | undefined;
  function setSnoozeAlarm() {
    const next = nextWake(store.state.snoozed);
    if (incognito || next === snoozeAlarm) return;
    snoozeAlarm = next;
    if (next === undefined) void chrome.alarms.clear(SNOOZE_ALARM);
    // Overdue already in Spaces imported from a file: at once.
    else void chrome.alarms.create(SNOOZE_ALARM, { when: Math.max(next, Date.now()) });
  }
  setSnoozeAlarm();
  store.onChange(setSnoozeAlarm);

  /** Spaces, pins and favorites: an incognito window has none of them, so these do nothing there. */
  const spacesOnly = <A extends unknown[]>(fn: (...args: A) => unknown) => (incognito ? () => undefined : fn);

  /** Settings show the regular profile's state, so an incognito window opens them over there. */
  function showSettings(pane?: string) {
    // A private window's Flecha would show, and forget, settings of its own.
    if (inPrivateFlecha()) return flash(here(), 'Settings are in the Flecha that opened this window');
    if (!incognito) return openSettings(pane);
    if (typeof chrome.flechaPrivate?.runInRegularProfile === 'function') {
      void chrome.flechaPrivate.runInRegularProfile(pane ? `openSettings:${pane}` : 'settings');
    }
  }

  handle({
    ready: sendState,
    newTab: (input: string) => openTab(input),
    navigate: (input: string) => {
      const chromeId = activeChromeId();
      if (chromeId === undefined) return openTab(input);
      void goTo(flechaIdFor(chromeId)!, resolveInput(input, store.state.searchEngine));
    },
    activate: (id: string) => store.activate(here().view, id),
    close: (id: string) => {
      store.closeTab(id);
      void unload([id]);
    },
    back: onActive((id) => chrome.tabs.goBack(id).catch(() => undefined)),
    forward: onActive((id) => chrome.tabs.goForward(id).catch(() => undefined)),
    reload: onActive((id) => chrome.tabs.reload(id)),
    switchSpace: (id: string) => store.switchSpace(here().view, id),
    moveSpace: spacesOnly((id: string, beforeId?: string) => store.moveSpace(String(id), typeof beforeId === 'string' ? beforeId : undefined)),
    newSpace: spacesOnly(() => {
      const win = here();
      if (win.view.only) return flash(win, 'New Spaces open in the main window');
      editSpace(store.newSpace(win.view).id, win);
    }),
    editSpace: spacesOnly((id: string) => editSpace(String(id))),
    newFolder: spacesOnly(() => store.newFolder(undefined, { view: here().view })),
    moveToNewFolder: spacesOnly((tabId: string) => {
      const { view } = here();
      const folderId = store.newFolder(undefined, { view });
      if (folderId) store.moveTab(view, String(tabId), { zone: 'pinned', folderId });
    }),
    tabMenu: (id: string) => tabMenu(String(id)),
    passwordMenu: () => passwordMenu(),
    spaceMenu: (id: string) => spaceMenu(String(id)),
    folderMenu: (id: string) => folderMenu(String(id)),
    agentFolderMenu: (id: string) => agentFolderMenu(String(id)),
    moveFolder: spacesOnly((id: string, to: { folderId?: string; beforeId?: string }) =>
      store.moveFolder(String(id), { spaceId: store.activeSpaceOf(here().view).id, folderId: to?.folderId, beforeId: to?.beforeId }),
    ),
    newFolderIn: spacesOnly((parentId: string) => store.newFolder(undefined, { parentId: String(parentId) })),
    moveToFolder: spacesOnly((tabId: string, folderId: string) => store.moveTab(here().view, String(tabId), { zone: 'pinned', folderId: String(folderId) })),
    setTabEmoji: spacesOnly((tabId: string, emoji: string) => store.setTabEmoji(String(tabId), typeof emoji === 'string' ? emoji : undefined)),
    setFolderEmoji: spacesOnly((folderId: string, emoji: string) => store.setFolderEmoji(String(folderId), typeof emoji === 'string' ? emoji : undefined)),
    revealTab: (tabId?: string) => {
      const win = here();
      const id = typeof tabId === 'string' ? tabId : store.activeTabOf(win.view)?.id;
      if (!id || !store.state.tabs[id]) return;
      store.revealTab(id);
      // A hidden sidebar slides out to show it.
      if (!win.view.sidebarVisible) {
        win.frame.sidebarPeek = true;
        sendState();
      }
      toWindow(win.id, 'reveal-tab', id);
    },
    resetSpaceTabs: spacesOnly((spaceId: string) => {
      const moved = store.resetPinned(String(spaceId));
      for (const { tabId, url: address } of moved) {
        const chromeId = live.get(tabId);
        if (chromeId !== undefined) void goTo(tabId, address);
      }
      flash(here(), moved.length ? tn('{n} pinned tab reset', '{n} pinned tabs reset', moved.length) : 'Pinned tabs are already home');
    }),
    mediaControl: (tabId: string, action: string) => {
      const win = here();
      const chromeId = live.get(String(tabId));
      if (action === 'dismiss' || chromeId === undefined) {
        media = undefined;
        return sendState();
      }
      void chrome.scripting
        .executeScript({ target: { tabId: chromeId, allFrames: true }, func: toggleMediaInPage })
        .then((results) => {
          const playing = results.some((r) => r.result === 'playing');
          media = { tabId: String(tabId), playing };
          sendState();
        })
        .catch(() => flash(win, 'This page’s media can’t be controlled from here'));
    },
    captureFullPage: () => {
      const win = here();
      return captureFullPage(win).catch((err) => {
        console.error('Flecha shell: full-page capture failed', err);
        flash(win, 'This page can’t be captured');
      });
    },
    copyQuote: async () => {
      const win = here();
      const tab = store.activeTabOf(win.view);
      const chromeId = activeChromeId(win);
      if (!tab || chromeId === undefined) return;
      const results = await chrome.scripting
        .executeScript({ target: { tabId: chromeId, allFrames: true }, func: () => String(getSelection() ?? '').trim() })
        .catch(() => []);
      const text = results.map((r) => r.result).find((t) => typeof t === 'string' && t);
      if (!text) return flash(win, 'Select some text on the page first');
      const quote = String(text).split(/\n+/).map((line) => `> ${line}`).join('\n');
      return copyToClipboard(`${quote}\n>\n> — [${tab.customTitle ?? tab.title}](${copyable(tab.url)})`, 'Quote copied', win);
    },
    exportSpaces: spacesOnly(() => exportSpaces()),
    // A Space's note, shared by every window (store.editNote puts their edits together).
    getSpaceNote: spacesOnly((id: string) => store.noteOf(String(id))),
    editSpaceNote: spacesOnly((id: string, base: string, text: string, from: string) => {
      const note = store.setNote(String(id), mergeEdit(String(base), String(text), store.noteOf(String(id))));
      if (note !== undefined) {
        broadcast('space-note', String(id), note, String(from));
        // At once: an editor sends its last words as its window goes, and Flecha may quit right after.
        store.saveNow();
      }
      return note;
    }),
    addPageToNotes: spacesOnly(async () => {
      const win = here();
      const space = store.activeSpaceOf(win.view);
      const tab = store.activeTabOf(win.view);
      const chromeId = activeChromeId(win);
      if (!tab) return flash(win, 'Open a page first');
      const results =
        chromeId === undefined
          ? []
          : await chrome.scripting
              .executeScript({ target: { tabId: chromeId, allFrames: true }, func: () => String(getSelection() ?? '').trim() })
              .catch(() => []);
      const selection = results.map((r) => r.result).find((t): t is string => typeof t === 'string' && !!t);
      const added = addPageToNote(store.noteOf(space.id), { title: tab.customTitle ?? tab.title, url: tab.url, selection }, NOTE_LIMIT);
      const note = added === undefined ? undefined : store.setNote(space.id, added);
      if (note === undefined) return flash(win, `The note of ${space.name} is full`);
      broadcast('space-note', space.id, note);
      flash(win, `Added to the note of ${space.name}`);
    }),
    importSpaces: spacesOnly((json: string) => call('importFlechaState', String(json))),
    // Ungroup keeps its tabs where the folder was; otherwise they go to the archive.
    deleteFolder: spacesOnly((id: string, keepTabs: boolean) => void unload(store.deleteFolder(String(id), !!keepTabs))),
    unloadFolder: spacesOnly((id: string) => {
      const folder = findFolder(store.activeSpaceOf(here().view).pinned, String(id));
      if (folder) void unload(pinnedTabIds(folder.children));
    }),
    setOverlay: (name: string, on: boolean) => {
      const win = here();
      if (on) win.frame.overlays.add(String(name));
      else win.frame.overlays.delete(String(name));
      sendFrame(win);
    },
    togglePin: spacesOnly((id: string) => store.togglePin(here().view, id)),
    toggleFavorite: spacesOnly((id: string) => store.toggleFavorite(here().view, id)),
    moveToSpace: spacesOnly((id: string, spaceId: string) => store.moveToSpace(id, spaceId)),
    // The folder, with all that is in it, goes to the end of the other Space's pinned tabs.
    moveFolderToSpace: spacesOnly((id: string, spaceId: string) => void store.moveFolder(String(id), { spaceId: String(spaceId) })),
    reloadTab: (id: string) => {
      const chromeId = live.get(id);
      if (chromeId === undefined) return;
      noteUse(id);
      void chrome.tabs.reload(chromeId);
    },
    goHome: (id: string) => {
      const tab = store.state.tabs[id];
      const home = tab?.homeUrl;
      const chromeId = live.get(id);
      // Already home: navigating to the same URL would reload the page (a double-click is easy to make by accident).
      if (!home || home === tab.url) return;
      if (chromeId !== undefined) void goTo(id, home);
      else store.updateTab(id, { url: home });
    },
    /** The page a pinned tab or favorite is on becomes its pinned address. */
    setHome: (id: string) => {
      const tab = store.state.tabs[id];
      if (tab?.homeUrl) store.updateTab(id, { homeUrl: tab.url });
    },
    closeTabs: (id: string, which: string) => void unload(store.closeTodayTabs(here().view, id, which === 'others' ? 'others' : 'below')),
    updateSpace: (id: string, patch: { name?: string; emoji?: string; color?: string }) => store.updateSpace(id, patch ?? {}),
    setPinnedCollapsed: (id: string, collapsed: boolean) => store.setPinnedCollapsed(String(id), !!collapsed),
    openApplePasswords: () => {
      const win = here();
      const opening = nativeHost?.openApplePasswords() ?? Promise.reject(new Error('no native host'));
      opening.catch(() => flash(win, 'The Passwords app didn’t open'));
    },
    openInSafari: (url: string) => {
      // Safari would go direct.
      if (isRelayed()) return flash(here(), 'Safari doesn’t use this connection, so the page stays here');
      const open = nativeHost?.openInSafari(String(url));
      // No helper (incognito, or it isn't installed): the link, to paste into another browser.
      if (!open) return copyToClipboard(String(url), 'Link copied: paste it into Safari or Chrome');
      return open.catch(() => copyToClipboard(String(url), 'Link copied: paste it into Safari or Chrome'));
    },
    // Answers only if Flecha is still here after all.
    restartFlecha: async () => {
      try {
        return (await nativeHost?.restartFlecha()) ?? 'failed';
      } catch (err) {
        console.warn('Flecha shell: Flecha couldn’t restart itself:', err);
        return 'failed';
      }
    },
    setTabSelection: (ids: string[]) => {
      here().selected = Array.isArray(ids) ? ids.map(String).filter((id) => store.state.tabs[id]) : [];
    },
    setLocalServersCollapsed: (collapsed: boolean) => store.setLocalServers({ collapsed: !!collapsed }),
    ignoreLocalPort: (port: number) => store.setLocalServers({ ignoredPorts: [...(store.state.ignoredLocalPorts ?? []), Number(port)] }),
    // Its open tabs reopen in the other partition (sync() finds them in the wrong one).
    setSpaceIsolated: spacesOnly((id: string, isolated: boolean) => {
      if (!canIsolate) return flash(here(), 'Separate cookies aren’t in this build yet');
      store.setIsolated(String(id), !!isolated);
    }),
    // The spike's clearSpaceData(): signs out of everything in the Space, then reloads its pages.
    clearSpaceData: spacesOnly(async (id: string) => {
      const space = store.state.spaces.find((s) => s.id === id);
      if (!space?.isolated || !canIsolate) return;
      await chrome.flechaPrivate.clearPartition(space.id);
      for (const tabId of store.allTabIds(space)) {
        const chromeId = live.get(tabId);
        if (chromeId !== undefined && livePartition.get(tabId) === space.id) void chrome.tabs.reload(chromeId);
      }
    }),
    deleteSpace: spacesOnly((id: string) => {
      if (store.state.spaces.length > 1) void unload(store.deleteSpace(id));
    }),
    toggleFolder: (id: string) => store.toggleFolder(id),
    renameFolder: (id: string, name: string) => store.renameFolder(id, name),
    moveTab: (id: string, target: DropTarget) => {
      nativeHost?.sessions.release(id);
      store.moveTab(here().view, id, target);
    },
    clearToday: () => void unload(store.clearToday(here().view)),
    renameTab: (id: string, title: string) => store.updateTab(id, { customTitle: String(title).trim() || undefined }),
    toggleMute: (id: string) => toggleMute(String(id)),
    sleepTab: async (id: string) => {
      const win = here();
      const reason = await sleepTab(String(id), await heldTabs(), true);
      if (reason && reason !== 'recent') flash(win, STAYS_AWAKE[reason] ?? 'This page can’t be put to sleep');
    },
    toggleSiteSleep: spacesOnly((id: string) => {
      const site = siteOf(store.state.tabs[id]?.url ?? '');
      const sites = store.state.neverSleepSites ?? [];
      if (site) store.setSleep({ neverSites: sites.includes(site) ? sites.filter((s) => s !== site) : [...sites, site] });
    }),
    snoozeTab: spacesOnly((id: string, wakeAt: number) => snoozeTab(String(id), Number(wakeAt))),
    flash: (message: string) => flash(here(), String(message)),
    openPalette: (mode: string) => openPalette(mode),
    closePalette: () => {
      const win = here();
      win.frame.paletteOpen = false;
      sendFrame(win);
      if (hasFrame() && win.id >= 0) void chrome.flechaPrivate.focus('page', win.id);
    },
    toggleSidebar: () => {
      if (tourKey('toggleSidebar')) return;
      const win = here();
      win.frame.sidebarPeek = false;
      store.setSidebarVisible(win.view, !win.view.sidebarVisible);
    },
    setSidebarPeek: (peek: boolean) => {
      const win = here();
      if (win.view.sidebarVisible || win.frame.sidebarPeek === !!peek) return;
      win.frame.sidebarPeek = !!peek;
      sendState();
    },
    setTabDragging: (dragging: boolean) => {
      const win = here();
      win.frame.tabDragging = !!dragging;
      sendFrame(win);
    },
    zoom: (step: number) => {
      const win = here();
      const chromeId = activeChromeId(win);
      if (chromeId === undefined) return;
      void chrome.tabs.get(chromeId).then(async (tab) => {
        // The new tab page is the shell's, as is the sidebar: zooming one zoomed both.
        if (isStartPage(tab) || isShellPage(tab)) return;
        const zoom = await chrome.tabs.getZoom(chromeId);
        const next = nextZoom(zoom, step);
        return chrome.tabs.setZoom(chromeId, next).then(() => refreshNav(win).then(sendState));
      });
    },
    splitWith: (id: string, side?: string, withId?: string) =>
      store.splitWith(here().view, String(id), side === 'left' ? 'left' : 'right', withId ? String(withId) : undefined),
    exitSplit: () => exitSplit(),
    swapSplit: () => store.swapSplit(here().view),
    dropToSplit: (id: string, side: string) => dropToSplit(String(id), side === 'left' ? 'left' : 'right'),
    tearOff: (id: string, x: number, y: number) => tearOff(String(id), Number(x), Number(y)),
    splitNew: (input: string) => {
      const { view } = here();
      store.splitWith(view, openTab(input, false, view).id);
    },
    openSettings: (pane?: string) => showSettings(typeof pane === 'string' ? pane : undefined),
    finishOnboarding: () => store.setOnboarded(true),
    setPreferences: (prefs: { theme?: string; searchEngine?: string; adBlock?: boolean }) => {
      if (prefs?.theme === 'system' || prefs?.theme === 'light' || prefs?.theme === 'dark') store.setPreferences({ theme: prefs.theme });
      if (prefs?.searchEngine) store.setSearchEngine(prefs.searchEngine as SearchEngineId);
      if (typeof prefs?.adBlock === 'boolean') store.setAdBlock(prefs.adBlock);
    },
    searchHistory: async (query: string) =>
      (await chrome.history.search({ text: String(query), maxResults: 50, startTime: 0 })).filter((h) => isWebPage(h.url)).map((h) => ({
        url: h.url ?? '',
        title: h.title || h.url || '',
        visits: h.visitCount ?? 0,
        lastVisit: h.lastVisitTime ?? 0,
      })),
    // An incognito window's new tab page doesn't show where you've been.
    topSites: async () => {
      if (incognito) return [];
      const sites = (await chrome.topSites.get()).filter((s) => isWebPage(s.url));
      void favicons.want(sites.map((s) => s.url));
      return sites.map((s) => ({ url: s.url, title: s.title || s.url, visits: 0, lastVisit: 0 }));
    },
    importFlechaState: spacesOnly((json: string) => {
      const win = here();
      const state = parseSpaces(String(json), store.state);
      // The tab ids change, so every open Chromium tab is closed and reopens on demand.
      const open = [...live.keys()];
      if (!state || !store.replaceState(state)) return flash(win, 'That isn’t a Flecha state file');
      void unload(open);
      // The imported Spaces come with their notes; the editors that have a note open take them up.
      for (const space of store.state.spaces) broadcast('space-note', space.id, store.noteOf(space.id));
      const tabs = Object.keys(state.tabs).length;
      const spaces = tn('{n} Space', '{n} Spaces', state.spaces.length);
      flash(win, t('Imported {spaces} and {tabs}', { spaces, tabs: tn('{n} tab', '{n} tabs', tabs) }));
    }),
  });

  registerSiteControls({ store, activeChromeId: () => activeChromeId(), window: () => windowIdOf(here()) });
  registerExtensions((url) => openTab(url));
  registerDrmSites({
    store,
    incognito,
    relayed: isRelayed,
    openInSafari: (address) => nativeHost?.openInSafari(address),
    flechaTabId: flechaIdFor,
    close: (id, backTo) => {
      const shown = backTo && [...wins.values()].find((win) => store.activeTabIdIn(win.view, store.activeSpaceOf(win.view)) === id);
      if (shown) store.activate(shown.view, backTo);
      store.closeTab(id);
      void unload([id]);
    },
    agentTabId: () => {
      const agent = nativeHost?.agentActivity();
      return agent?.connected ? agent.tabId : undefined;
    },
    notice: (windowId, site, address) => toWindow(windowId, 'drm-site', { site, url: address }),
    flash: flashIn,
  });

  // ---- commands by id, for keyboard shortcuts (the Electron spike's buildMenu) ----

  /** A tab's address as a copy should have it: without its trackers, unless Settings say otherwise. */
  const copyable = (address: string) => linkToCopy(address, store.state.cleanLinks);

  /** Copies through the window's frame page: the background has no document for the clipboard. */
  async function copyToClipboard(text: string, message: string, win = here()) {
    broadcast('clipboard', await windowIdOf(win), { text, message });
  }

  /** The whole page as a PNG in Downloads, through the DevTools protocol (captureVisibleTab stops at the window). */
  async function captureFullPage(win: Win) {
    const tab = store.activeTabOf(win.view);
    const chromeId = activeChromeId(win);
    if (!tab || chromeId === undefined || !isWebPage(tab.url)) return flash(win, 'Open a web page to capture it');
    if (!(await hold(chromeId, 'capture'))) return flash(win, 'This page can’t be captured');
    try {
      flash(win, 'Capturing the page…');
      const metrics = await send<{ cssContentSize: { width: number; height: number } }>(chromeId, 'Page.getLayoutMetrics');
      const size = metrics?.cssContentSize;
      // Very tall pages are cut at 16384px, Chromium's largest image.
      const clip = size && { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 16384), scale: 1 };
      const shot = await send<{ data: string }>(chromeId, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, ...(clip ? { clip } : {}) });
      if (!shot?.data) throw new Error('no image');
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      // Local time, as the Mac's own screenshots are named.
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} at ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
      const name = `${host(tab.url) || 'page'} ${stamp}.png`;
      await chrome.downloads.download({ url: `data:image/png;base64,${shot.data}`, filename: name, saveAs: false });
      flash(win, 'Full-page screenshot saved to Downloads');
    } finally {
      await release(chromeId, 'capture');
    }
  }

  /** Every Space, pinned tab and favorite as a JSON file in Downloads; Today and the archive come along. */
  async function exportSpaces() {
    const win = here();
    await chrome.downloads.download({
      url: `data:application/json;base64,${base64(new TextEncoder().encode(spacesJson(store.state)))}`,
      filename: `Flecha Spaces ${dayOf(Date.now())}.json`,
      saveAs: false,
    });
    flash(win, `${store.state.spaces.length} Spaces exported to Downloads`);
  }

  /** ⌘1–⌘8 pick a tab by position (favorites, then pinned, then today); ⌘9 the last one. */
  function selectTabIndex(index: number) {
    const { view } = here();
    const ids = store.listedTabIds(view);
    const id = index < 0 ? ids[ids.length - 1] : ids[index];
    if (id) store.activate(view, id);
  }

  /** Next and previous tab, in sidebar order. Tabs another window has on screen are passed over: stepping by them would take them from it. */
  function cycleTab(step: 1 | -1) {
    const { view } = here();
    const space = store.activeSpaceOf(view);
    const active = store.activeTabIdIn(view, space);
    const ids = store.listedTabIds(view).filter((id) => id === active || !store.shownElsewhere(id, view));
    if (!ids.length) return;
    const i = active ? ids.indexOf(active) : -1;
    store.activate(view, ids[(i + step + ids.length) % ids.length]);
  }

  /**
   * Recent tab (lib/recentTabs.ts): back through the tabs this window has shown in its Space,
   * by when it last showed them. Each window has its own history; a tab that is on screen in
   * another window now isn't part of the walk.
   */
  function recentTab() {
    const win = here();
    const { view } = win;
    const space = store.activeSpaceOf(view);
    const active = store.activeTabIdIn(view, space);
    const tabs = store.listedTabIds(view).flatMap((id) => {
      const lastActive = store.lastShown(view, id);
      return lastActive !== undefined && (id === active || !store.shownElsewhere(id, view)) ? [{ id, lastActive }] : [];
    });
    const next = stepRecent(win.recentWalk, space.id, tabs, active, Date.now());
    if (!next) return;
    win.recentWalk = next.walk;
    store.activate(view, next.tabId);
    // A tab the walk only passed through wasn't used: it keeps the time it had.
    if (next.passed) {
      view.recent[next.passed.tabId] = next.passed.lastActive;
      store.updateTab(next.passed.tabId, { lastActive: next.passed.lastActive });
    }
  }

  function cycleSpace(step: 1 | -1) {
    const { view } = here();
    const spaces = store.state.spaces;
    const i = spaces.findIndex((sp) => sp.id === view.activeSpaceId);
    store.switchSpace(view, spaces[(i + step + spaces.length) % spaces.length].id);
  }

  /** A command on the active tab, if there is one. */
  const withTab = (fn: (tab: TabInfo, win: Win) => unknown) => () => {
    const win = here();
    const tab = store.activeTabOf(win.view);
    if (tab) return fn(tab, win);
  };

  /** ⌘⇧C and ⌥⌘C: every selected tab when more than one is, else the active tab. */
  const copyTabs = (one: (tab: TabInfo) => string, many: (tabs: TabInfo[]) => string, noun: 'link' | 'Markdown link') => () => {
    const copied = (n: number) => (noun === 'link' ? tn('Link copied', '{n} links copied', n) : tn('Markdown link copied', '{n} Markdown links copied', n));
    const win = here();
    const tabs = win.selected.map((id) => store.state.tabs[id]).filter((t): t is NonNullable<typeof t> => !!t);
    if (tabs.length > 1) return copyToClipboard(many(tabs), copied(tabs.length), win);
    const tab = store.activeTabOf(win.view);
    if (tab) return copyToClipboard(one(tab), copied(1), win);
  };
  const markdownLink = (tab: TabInfo) => `[${tab.customTitle ?? tab.title}](${copyable(tab.url)})`;

  const commands: Record<ShortcutId | 'closePeek', () => unknown> = {
    newTab: () => openPalette('new-tab'),
    openLocation: () => openPalette('navigate'),
    back: () => call('back'),
    forward: () => call('forward'),
    reload: () => call('reload'),
    hardReload: onActive((id) => chrome.tabs.reload(id, { bypassCache: true })),
    // TODO(chromium): Chromium's own find bar does find in page; when a native patch routes ⌘F
    // here instead, whatever module draws Flecha's find bar handles this command.
    find: () => call('find'),
    toggleSidebar: () => call('toggleSidebar'),
    settings: () => showSettings(),
    nextWindow: () => cycleWindow(1),
    previousWindow: () => cycleWindow(-1),
    newFlechinha: () => call('newFlechinha'),
    closeTab: withTab((tab) => call('close', tab.id)),
    reopenTab: () => {
      const item = store.popArchive();
      if (item) openTab(item.url);
    },
    nextTab: () => cycleTab(1),
    previousTab: () => cycleTab(-1),
    recentTab,
    pinTab: spacesOnly(withTab((tab, win) => store.togglePin(win.view, tab.id))),
    duplicateTab: withTab((tab) => openTab(tab.url)),
    muteTab: withTab((tab) => toggleMute(tab.id)),
    clearToday: () => call('clearToday'),
    copyLink: copyTabs((tab) => copyable(tab.url), (tabs) => tabs.map((t) => copyable(t.url)).join('\n'), 'link'),
    copyMarkdown: copyTabs(markdownLink, (tabs) => tabs.map((t) => `- ${markdownLink(t)}`).join('\n'), 'Markdown link'),
    screenshot: () => call('capturePage'),
    nextSpace: () => cycleSpace(1),
    previousSpace: () => cycleSpace(-1),
    newSpace: () => call('newSpace'),
    splitNew: () => openPalette('split'),
    exitSplit: () => exitSplit(),
    zoomIn: () => call('zoom', 1),
    zoomOut: () => call('zoom', -1),
    actualSize: () => call('zoom', 0),
    summarizePage: () => call('openAi', 'summarize'),
    // Owned by other shell modules, which handle a hub command of the same name.
    devTools: () => call('devTools'),
    responsive: () => call('toggleResponsive'),
    nextEnvironment: () => call('nextEnvironment'),
    editBoost: () => call('editBoost'),
    closePeek: () => call('closePeek'),
    openPeekAsTab: () => call('promotePeek'),
    viewSource: withTab((tab, win) => isWebPage(tab.url) && addTab(win.view, `view-source:${tab.url}`, { activate: true })),
    shortcuts: () => showSettings('shortcuts'),
  };

  /**
   * Runs a command by its id in lib/shortcuts.ts, plus "tab1"…"tab9" (⌘1…⌘9, 9 is the
   * last tab) and "space1"…"space9" (⌃1…⌃9). "tabN" / "spaceN" take the number as `n`.
   * Returns whether the id is a command.
   */
  function runCommand(id: string, n?: number): boolean {
    const numbered = /^(tab|space)(\d|N)$/.exec(id);
    if (numbered) {
      const i = numbered[2] === 'N' ? Number(n) : Number(numbered[2]);
      if (!Number.isInteger(i) || i < 1 || i > 9) return false;
      if (numbered[1] === 'tab') selectTabIndex(i === 9 ? -1 : i - 1);
      else if (store.state.spaces[i - 1]) store.switchSpace(here().view, store.state.spaces[i - 1].id);
      return true;
    }
    if (!Object.hasOwn(commands, id)) return false;
    void Promise.resolve(commands[id as keyof typeof commands]()).catch((err) => console.error(`Flecha shell: "${id}" failed`, err));
    return true;
  }
  handle({ run: (id: string, n?: number) => runCommand(String(id), n) });

  registerSettings({
    store,
    view: () => here().view,
    unload: (ids) => void unload(ids),
    broadcastState: sendState,
    isOpen: (id) => live.has(id),
    load: (id, url) => {
      const chromeId = live.get(id);
      if (chromeId !== undefined) void goTo(id, url);
    },
    agentEndpoint: () => nativeHost?.agentEndpoint(),
    hostError: () => nativeHost?.hostError(),
    spacesBackup: () => spacesBackup,
    openPrivacySettings: async () => nativeHost?.openPrivacySettings(),
    defaultBrowser: () => defaultBrowser,
    makeDefaultBrowser: async () => {
      await call('makeDefaultBrowser');
      await refreshDefaultBrowser();
    },
    reopen: (address) => void openTab(address),
    openFullDiskAccess: async () => {
      if (!nativeHost) throw new Error('Flecha’s helper isn’t running');
      await nativeHost.openFullDiskAccess();
    },
    clearAgentHistory: (since) => nativeHost?.sessions.clearSince(since),
    clearIsolatedSpaces: async () => {
      if (!canIsolate) return;
      for (const space of store.state.spaces) if (space.isolated) await chrome.flechaPrivate.clearPartition(space.id).catch(() => undefined);
    },
  });
  void refreshDefaultBrowser();
  chrome.windows.onFocusChanged.addListener((id) => id !== chrome.windows.WINDOW_ID_NONE && void refreshDefaultBrowser());

  // Boosts, environments, local servers, the responsive view, console errors and ad blocking.
  features = registerFeatures({
    store,
    view: () => here().view,
    broadcastState: sendState,
    liveTabId: (id) => live.get(id),
    activeChromeTabId: () => activeChromeId(),
    openTab: (url) => void openTab(url),
    selectedTabIds: () => here().selected.filter((id) => store.state.tabs[id]),
    loadTab: async (id) => live.get(id) ?? (await openChromeTab(id, false, here())),
  });

  const connection = registerConnection({
    broadcastState: sendState,
    here: () => {
      const win = here();
      return { windowId: win.id, chromeId: activeChromeId(win) };
    },
    openSettings: (pane) => showSettings(pane),
    open: (address) => void openTab(address),
    closeTabs: async (chromeIds) => {
      const ids = chromeIds.map(flechaIdFor).filter((id) => id !== undefined);
      const others = chromeIds.filter((chromeId) => !flechaIdFor(chromeId));
      for (const id of ids) store.closeTab(id, { goOn: false });
      await unload(ids);
      await chrome.tabs.remove(others).catch(() => undefined);
    },
    preferences: () => ({ ...followedPreferences(store.state), sidebarVisible: store.state.sidebarVisible }),
  });

  // Imports and the coding-agent bridge, through Flecha's native messaging host. Both are
  // about your regular Spaces, so incognito windows have neither.
  if (!incognito) nativeHost = registerNativeHost({
    store,
    // The agent works in the window in front.
    view: () => focused().view,
    broadcastState: sendState,
    saveBoost: async (...args) => features?.saveBoost(...args),
    getBoost: async (name) => features?.getBoost(name),
    deleteBoost: async (name) => features?.deleteBoost(name),
    toFrontWindow: (name, ...args) => toWindow(focused().id, name, ...args),
    connection: hostEvents,
    tabs: {
      open: (url, background) => openTab(url, !background, focused().view).id,
      chromeTab: async (id) => {
        await syncing;
        // An agent's tab is in use without being on screen.
        noteUse(id);
        if (await wake(id)) await loaded(live.get(id)!);
        return live.get(id) ?? (store.state.tabs[id] ? openChromeTab(id, false, focused()) : undefined);
      },
      activate: (id) => store.activate(focused().view, id),
      close: (id, keep) => {
        store.closeTab(id, { keep });
        void unload([id]);
      },
    },
  });
  if (!incognito && !inPrivateFlecha()) {
    registerTailscale({
      tabs: () => [...live].map(([id, chromeId]) => ({ id, chromeId, spaceId: store.locate(id)?.space?.id })),
      spaces: () => store.state.spaces.map(({ id, name, emoji }) => ({ id, name, emoji })),
      open: (address) => void openTab(address),
      broadcastState: sendState,
      flash: (chromeId, message) => void chrome.tabs.get(chromeId).then((tab) => tab.active && flashIn(tab.windowId, message), () => undefined),
    });
    // A tab or a folder moved to another Space, a Space deleted.
    store.onChange(countTabs);
  }
  if (nativeHost) connection.attach(nativeHost.host);

  if (nativeHost) spacesBackup = new SpacesBackup(store, nativeHost.backup, IS_MAC, () => broadcast('settings:changed'));
  if (nativeHost) registerTorrents({ store, host: nativeHost.torrents, window: (id) => (id !== undefined && wins.has(id) ? id : focused().id), flash: (id, message) => flashIn(id, message) });
  registerSiteCopy({
    host: () => nativeHost,
    page: () => {
      const win = here();
      const tab = store.activeTabOf(win.view);
      const chromeId = activeChromeId(win);
      return tab && chromeId !== undefined ? { chromeId, url: tab.url, title: tab.title } : undefined;
    },
    openTab: async (beside) => {
      const { windowId } = await chrome.tabs.get(beside);
      const partition = canIsolate ? await chrome.flechaPrivate.getTabPartition(beside) : '';
      creating++;
      try {
        const options = { windowId, url: 'about:blank', active: false };
        const id = partition ? await chrome.flechaPrivate.createTab({ ...options, partition }) : (await chrome.tabs.create(options)).id!;
        workTabs.add(id);
        await rememberWork();
        return { id, separate: !!partition };
      } finally {
        creating--;
      }
    },
    closeTab: (id) => {
      if (!workTabs.delete(id)) return;
      void rememberWork();
      ours.add(id);
      void chrome.tabs.remove(id).catch(() => ours.delete(id));
    },
  });

  onConnect((page) => {
    // A new window's sidebar may be up before any of its tabs has said the window is there.
    if (page.windowId !== undefined && !page.flechinha && !wins.has(page.windowId)) void ensureWin(page.windowId).then(sendState);
    sendState();
    // As Flecha starts, so that after a restart it says whether graphics are back.
    if (page.windowId !== undefined && !page.flechinha) setTimeout(sayGraphics, 3000, page.windowId);
    void siteIcons.all().then((icons) => broadcast('site-icons', icons));
  });

  // Flecha's keyboard shortcuts, taken by the browser before the page (patch 0016).
  registerNative({
    store,
    chromeTabId: (id) => live.get(id),
    flechaTabId: (chromeId) => flechaIdFor(chromeId),
    view: () => here().view,
    viewOfWindow: (windowId) => wins.get(windowId)?.view,
    run: async (command, windowId) => {
      // Next window is the same from any window, a Flechinha too.
      if (command === 'nextWindow' || command === 'previousWindow') return void cycleWindow(command === 'nextWindow' ? 1 : -1, windowId !== undefined && windowId >= 0 ? windowId : undefined);
      // In a Flechinha, its own toolbar answers the shortcuts that are about its page; those
      // about no window in particular (ANYWHERE) run as they do elsewhere, and the rest, about
      // tabs and Spaces, do nothing there. The browser is asked: it opens the Flechinhas for
      // links from other apps itself, without telling the shell.
      if (!ANYWHERE.has(command) && (await isFlechinhaWindow(windowId))) return broadcast('flechinha:command', windowId, command);
      // The Peek of the window the keys were pressed in, which need not be the main one.
      if (command === 'openPeekAsTab') return void call('promotePeek', windowId);
      // A Peek is in front but isn't a tab: shortcuts about the page go to it, never to the
      // tab behind it.
      const inPeek = peekShortcut(command);
      const peek = inPeek && (await peekIn(windowId));
      if (inPeek && peek && windowId !== undefined) {
        if (inPeek.kind === 'page') return void peekCommand(inPeek.command, windowId);
        if (inPeek.kind === 'close') return void chrome.flechaPrivate.closePeek(windowId);
        if (inPeek.kind === 'link') {
          const markdown = inPeek.command === 'copyMarkdown';
          const link = copyable(peek.url);
          void copyToClipboard(markdown ? `[${peek.title || peek.url}](${link})` : link, markdown ? 'Markdown link copied' : 'Link copied');
        }
        return;
      }
      // Something only this copy can do, asked for by an incognito window (runInRegularProfile).
      const wanted = /^hub:(\S+) ?(.*)$/.exec(command);
      if (wanted) return void call(wanted[1], wanted[2] || undefined);
      // Settings on a pane, asked for by an incognito window (runInRegularProfile).
      const pane = /^openSettings:(\w+)$/.exec(command);
      if (pane) return void openSettings(pane[1]);
      const numbered = /^select(Tab|Space):(\d)$/.exec(command);
      // In the window the keys were pressed in (-1: none, so the window in front).
      const win = await ensureWin(windowId);
      callAs(win ? { windowId: win.id } : undefined, () => runCommand(numbered ? `${numbered[1].toLowerCase()}${numbered[2]}` : command));
    },
    // Into a Flechinha: the page leaves its Space without closing.
    releaseTab: (id) => {
      live.delete(id);
      livePartition.delete(id);
      rememberLive();
      store.closeTab(id);
    },
    // Back from a Flechinha ("Open in Flecha"): an active Today tab in the current Space.
    adoptTab: (chromeId) => adoptTab(chromeId),
  });
  sync();
  if (reopenAfterStart) void reopenLastSession().then(sync);
  wantFavicons();
  // Arc's auto-archive, hourly as in Electron. An alarm, since the background sleeps.
  // Made once: making it again on every wake would restart the hour.
  // (Incognito tabs are never archived: they go with their window.)
  if (!incognito) void chrome.alarms.get(ARCHIVE_ALARM).then((alarm) => void (alarm ?? chrome.alarms.create(ARCHIVE_ALARM, { periodInMinutes: 60 })));
  const archiveStale = () => void unload(store.archiveStale());
  const backUpIfDue = () => void spacesBackup?.runIfDue();
  // The background starts again whenever it has slept: only a new session counts, then the hourly alarm.
  if (!restored) backUpIfDue();
  void chrome.alarms.get(SLEEP_ALARM).then((alarm) => void (alarm ?? chrome.alarms.create(SLEEP_ALARM, { periodInMinutes: 5 })));

  store.onChange(saveWindowsSoon);
  return { onCreated, onUpdated, onActivated, onRemoved, onFocus, closeWin, openPalette, runCommand, archiveStale, backUpIfDue, wakeSnoozed, sleepIdle, replaced, restoreScroll, saveWindowsSoon };
}

/** Why "Put to Sleep" didn't, for the reasons that hold even then. */
const STAYS_AWAKE: Partial<Record<AwakeReason, string>> = {
  shown: 'It’s on screen, so it stays awake',
  playing: 'It’s playing, so it stays awake',
  held: 'DevTools or an agent is using it',
  unsent: 'It has changes you may not have sent',
  capturing: 'It’s in a call or recording, so it stays awake',
  isolated: 'Its Space has its own cookies: it stays awake',
};

const url = (tab: chrome.tabs.Tab) => tab.pendingUrl || tab.url || '';
const host = (address: string) => {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** Base64 in chunks: spreading a big state file into one call overflows the stack. */
function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Runs in the page (chrome.scripting): pauses whatever plays, or plays what was playing last.
 * Answers "playing" or "paused" for the frame that has media, nothing for frames without.
 */
function toggleMediaInPage(): 'playing' | 'paused' | undefined {
  const all = [...document.querySelectorAll<HTMLMediaElement>('video, audio')];
  if (!all.length) return undefined;
  const playing = all.filter((m) => !m.paused);
  if (playing.length) {
    for (const m of playing) {
      m.pause();
      m.dataset.flechaPaused = '1';
    }
    return 'paused';
  }
  const resume = all.filter((m) => m.dataset.flechaPaused);
  for (const m of resume.length ? resume : all.slice(0, 1)) {
    delete m.dataset.flechaPaused;
    void m.play().catch(() => undefined);
  }
  return 'playing';
}
/** Flecha's own pages (the sidebar opened in a tab while debugging, say) aren't browsing tabs. */
const isShellPage = (tab: chrome.tabs.Tab) => url(tab).startsWith(chrome.runtime.getURL(''));
/** Sites worth suggesting: not Flecha's or Chromium's own pages. */
const isWebPage = (address = '') => /^https?:/.test(address);
const isStartPage = (tab: chrome.tabs.Tab) => /^chrome:\/\/(newtab|new-tab-page)\/?$/.test(url(tab));

// Listeners go on in the first turn, or Chromium drops the event that woke the background;
// each waits for the saved state to load.
const ready = start();
listen(ready);

/**
 * Runs a Flecha command by id (lib/shortcuts.ts, plus tab1…tab9 and space1…space9), as
 * the Electron spike's menu accelerators did: for keyboard shortcuts from the browser
 * (chrome.flechaPrivate.onShortcut). Resolves to whether the id is a command. The same is the
 * hub command "run", for pages.
 */
export function run(id: string, n?: number): Promise<boolean> {
  return ready.then((r) => r.runCommand(id, n));
}
registerDownloads();
chrome.tabs.onCreated.addListener((tab) => void ready.then((r) => r.onCreated(tab)));
chrome.tabs.onUpdated.addListener((id, info, tab) => void ready.then((r) => r.onUpdated(id, info, tab)));
chrome.tabs.onActivated.addListener((info) => void ready.then((r) => r.onActivated(info)));
chrome.tabs.onRemoved.addListener((id, info) => void ready.then((r) => r.onRemoved(id, info)));
chrome.tabs.onReplaced.addListener((id, was) => void ready.then((r) => r.replaced(id, was)));
chrome.webNavigation.onDOMContentLoaded.addListener(({ tabId, frameId, url }) => frameId === 0 && void ready.then((r) => r.restoreScroll(tabId, url)));
chrome.windows.onFocusChanged.addListener((id) => id !== chrome.windows.WINDOW_ID_NONE && void ready.then((r) => r.onFocus(id)));
chrome.windows.onRemoved.addListener((id) => void ready.then((r) => r.closeWin(id)));
chrome.windows.onBoundsChanged.addListener(() => void ready.then((r) => r.saveWindowsSoon()));
watchFramePages();
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ARCHIVE_ALARM) return;
  void ready.then((r) => {
    r.archiveStale();
    r.backUpIfDue();
  });
});
chrome.alarms.onAlarm.addListener((alarm) => alarm.name === SNOOZE_ALARM && void ready.then((r) => r.wakeSnoozed()));
chrome.alarms.onAlarm.addListener((alarm) => alarm.name === SLEEP_ALARM && void ready.then((r) => r.sleepIdle()));

// Until the native patch opens it on its own, the toolbar button opens the sidebar.
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// ⌘L: the browser sends this instead of focusing its hidden address bar (patch 0009).
chrome.commands.onCommand.addListener((command) => {
  if (command === 'flecha-open-location') void ready.then((r) => r.openPalette('navigate'));
});
