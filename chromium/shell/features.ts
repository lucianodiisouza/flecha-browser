/**
 * Flecha's developer features in the Chromium shell: Boosts, Environments, local dev servers,
 * the responsive view and console error badges, and the ad blocker. Each lives in
 * features/*.ts; this wires them to the Store and the hub.
 *
 * The feature modules add their Chromium listeners as they are imported, in the background's
 * first turn, so an event that wakes the background (a page loading, a console error) isn't lost.
 */
import type { SubtitlesView, WindowView, SignInKind } from '../shared/types';
import type { Store } from '../shared/store';
import type { LocalServer } from '../shared/types';
import type { BoostKind } from './lib/boostFiles';
import type { AiTask } from './lib/localAi';
import type { WritingTask } from './lib/writing';
import { describe as describeEnvironment } from './lib/environments';
import { navigateTab } from './lib/navigate';
import { displayKeys } from './lib/shortcuts';
import { t } from '../shared/i18n';
import { broadcast, callAs, caller, flashIn, handle, run, windowOf } from './hub';
import { MAX_PAGES, MIN_PAGES } from './lib/aiCompare';
import { compareTabs, openAi } from './features/localAi';
import { peekIn } from './native';
import './features/aiMenu';
import { registerTidyTabs } from './features/tidyTabs';
import { openWriting } from './features/writing';
import * as boosts from './features/boosts';
import { consoleErrors, watchConsoleErrors } from './features/consoleErrors';
import { watchLocalServers } from './features/localServers';
import { responsive } from './features/responsive';
import { registerPageSearch } from './features/pageSearch';
import { setAdBlocking } from './features/adblock';
import { setUnsafeSites } from './features/unsafeSites';
import { applePasswords, fillCode, fillPassword, peekPromoted, signInKinds, sitePasswordsPage, suggestPassword, watchSignInFields } from './features/passwordFill';
import { showPasswordMenu } from './features/passwordMenu';
import { passwordsHeldDismissed, sayPasswordsHeld } from './features/passwordsHeld';
import { turnOffICloudPasswords } from './passwords';
import type { CompiledBoost } from '../shared/compileBoost';
import { followPrivacy } from './features/privacy';
import { inPrivateFlecha, inTorWindow } from './connection';
import { leftAlone, refuseCookies, setRefuseCookies } from './features/refuseCookies';
import { toggleReader } from './features/readerMode';
import { setDark, syncDarkMode } from './features/darkSites';
import { darkFor, darkSiteOf } from './lib/darkMode';
import { registerSubtitles } from './features/subtitles';

export interface FeaturesContext {
  store: Store;
  /** The view of the window the running command is for (background.ts here()). */
  view(): WindowView;
  /** Sends every page the new state. */
  broadcastState(): void;
  /** The Chromium tab showing a Flecha tab, if it is open. */
  liveTabId(flechaTabId: string): number | undefined;
  /** The Chromium tab of the active Flecha tab. */
  activeChromeTabId(): number | undefined;
  /** Opens a page in a tab of the window the running command is for. */
  openTab(url: string): void;
  /** The Flecha tabs selected in the calling window's sidebar. */
  selectedTabIds(): string[];
  /** The Chromium tab showing a Flecha tab, opened in the background if it wasn't. */
  loadTab(flechaTabId: string): Promise<number | undefined>;
}

/** What the background's uiState() reads from the features. */
export interface Features {
  localServers(): LocalServer[];
  consoleErrors(): Record<string, number>;
  boostedHosts(): string[];
  signIn(): Record<string, SignInKind>;
  getBoost(name: string): Promise<boosts.BoostFile | undefined>;
  deleteBoost(name: string): Promise<void>;
  saveBoost(name: string, code: string, build?: CompiledBoost): Promise<boosts.BoostFile | undefined>;
  cookieBannersLeft(): string[];
  /** Whether Tidy Tabs can be undone in a Space. */
  canUndoTidy(spaceId: string): boolean;
  subtitling(): SubtitlesView | undefined;
}

export function registerFeatures(ctx: FeaturesContext): Features {
  const { store } = ctx;
  const flechaIdFor = (chromeId: number) => Object.keys(store.state.tabs).find((id) => ctx.liveTabId(id) === chromeId);

  // ---- Boosts ----
  const boostsChanged = () => {
    broadcast('boosts:changed');
    ctx.broadcastState();
  };
  void boosts.ready().then(ctx.broadcastState);
  const getBoost = async (name: string) => {
    await boosts.ready();
    return boosts.get(name);
  };
  const deleteBoost = async (name: string) => {
    await boosts.ready();
    await boosts.remove(name);
    boostsChanged();
  };
  const saveBoost: Features['saveBoost'] = async (name, code, build) => {
    await boosts.ready();
    const saved = await boosts.save(name, code, { build });
    if (saved) boostsChanged();
    return saved;
  };

  // ---- local dev servers ----
  // Not from a private window: they don't open there (native-host/privateWindow.ts).
  const servers = inPrivateFlecha() ? { servers: () => [] } : watchLocalServers(() => ctx.broadcastState());

  // ---- console errors ----
  watchConsoleErrors(() => ctx.broadcastState());

  // ---- passwords: the key in the address bar, and the right-click menu, follow the page ----
  watchSignInFields(() => {
    void showPasswordMenu();
    void sayPasswordsHeld();
    ctx.broadcastState();
  });

  // ---- finding seen pages by meaning ----
  registerPageSearch(store, ctx.view);

  // ---- automatic subtitles ----
  const subtitles = registerSubtitles(ctx);

  // ---- responsive view ----
  const phone = responsive(ctx);

  // ---- Tidy Tabs ----
  const tidy = registerTidyTabs(ctx);

  // ---- ad blocker: follows state.adBlock, whoever changes it (Settings, the tour) ----
  const adBlockOn = () => store.state.adBlock !== false;
  void setAdBlocking(adBlockOn());

  // ---- the warning before dangerous sites: on unless turned off in Settings ----
  const warnOn = () => store.state.warnUnsafeSites !== false;
  setUnsafeSites(warnOn());
  // ---- privacy for every day: follows state.privacy ----
  void followPrivacy(store.state.privacy, inTorWindow);
  // ---- cookie banners: follows state.refuseCookieBanners and the sites left out ----
  refuseCookies(() => ({ on: !!store.state.refuseCookieBanners, exceptions: store.state.cookieBannerExceptions ?? [] }), ctx.broadcastState);
  void setRefuseCookies(!!store.state.refuseCookieBanners);

  // ---- Dark Mode for sites that have none ----
  syncDarkMode(store.state);

  store.onChange(() => {
    phone.sync();
    void setAdBlocking(adBlockOn());
    setUnsafeSites(warnOn());
    void followPrivacy(store.state.privacy, inTorWindow);
    void setRefuseCookies(!!store.state.refuseCookieBanners);
    syncDarkMode(store.state);
  });
  // A mirror's Chromium tab can open without a Store change (the background opening it on show).
  chrome.tabs.onCreated.addListener(() => setTimeout(phone.sync, 0));
  phone.sync();

  handle({
    // ⌥⌘B and the site menu: the active site's boost, created from the template the first time.
    editBoost: async (kind: BoostKind) => {
      const name = await boosts.fileFor(store.activeTabOf(ctx.view())?.url, kind === 'styles' ? 'styles' : 'script');
      if (name) boostsChanged();
      // No site (a blank tab): the list, as Electron opened the folder.
      await boosts.openPage(name);
    },
    // `flechinhaTab`: the page of the Flechinha that asks, which no main window has.
    openAi: async (task: AiTask, flechinhaTab?: number) => {
      const windowId = windowOf(caller());
      const tab = flechinhaTab ?? ctx.activeChromeTabId();
      // A Peek is in front of the active tab.
      await openAi(task, (await peekIn(windowId)) ? { peek: windowId } : { tab });
    },
    compareTabs: async (ids?: string[]) => {
      const from = caller();
      const space = store.activeSpaceOf(ctx.view());
      const selected = ctx.selectedTabIds();
      // A phone-sized mirror is the same page twice.
      const split = space.splitMode === 'responsive' ? [] : (space.split ?? []);
      const chosen = Array.isArray(ids) ? ids.map(String).filter((id) => store.state.tabs[id]) : selected.length > 1 ? selected : split;
      if (chosen.length < MIN_PAGES || chosen.length > MAX_PAGES) return flashIn(windowOf(from), `Select ${MIN_PAGES} to ${MAX_PAGES} tabs to compare, or put two in split view`);
      const tabs = await Promise.all(chosen.map((id) => callAs(from, () => ctx.loadTab(id))));
      await compareTabs(tabs.filter((id) => id !== undefined));
    },
    openWriting: (task: WritingTask) => openWriting(task, ctx.activeChromeTabId()),
    openBoostsFolder: () => boosts.openPage(),
    'settings:open-boosts': () => boosts.openPage(),
    'boosts:list': () => boosts.list(),
    'boosts:get': (name: string) => boosts.get(String(name)),
    'boosts:create': async (host: string, kind: BoostKind) => {
      const name = await boosts.create(String(host), kind);
      if (name) boostsChanged();
      return name;
    },
    'boosts:save': (name: string, code: string, build?: CompiledBoost) =>
      saveBoost(String(name), String(code), build && typeof build === 'object' ? build : undefined),
    'boosts:delete': async (name: string) => {
      await deleteBoost(String(name));
    },

    // ⌥⌘E: the same page on the project's next environment.
    nextEnvironment: () => {
      const tab = store.activeTabOf(ctx.view());
      const env = tab && describeEnvironment(tab.url, store.state.environments);
      const chromeId = ctx.activeChromeTabId();
      if (!env?.switches.length || chromeId === undefined) return;
      void navigateTab(chromeId, env.switches[0].url);
    },

    toggleResponsive: () => phone.toggle(),

    // A Flechinha's toolbar names its page; elsewhere it's the active tab.
    fillPassword: (tabId?: number) => fillPassword(tabId ?? ctx.activeChromeTabId()),
    suggestPassword: (tabId?: number) => suggestPassword(tabId ?? ctx.activeChromeTabId()),
    applePasswords: () => applePasswords(ctx.activeChromeTabId()),
    passwordsHeldDismissed: () => passwordsHeldDismissed(),
    turnOffICloudPasswords: () => turnOffICloudPasswords(),
    fillCode: (code: string, tabId?: number) => fillCode(tabId ?? ctx.activeChromeTabId(), String(code)),
    peekPromoted: (windowId?: number) => peekPromoted(windowId),
    sitePasswords: () => ctx.openTab(sitePasswordsPage(store.activeTabOf(ctx.view())?.url)),

    toggleDarkSite: async () => {
      const win = windowOf(caller());
      const url = store.activeTabOf(ctx.view())?.url;
      const site = darkSiteOf(url);
      const chromeId = ctx.activeChromeTabId();
      if (!site || chromeId === undefined) return flashIn(win, 'Dark Mode isn’t available on this page');
      const on = !darkFor(store.state, url);
      store.setDarkSite(site, on);
      const state = await setDark(chromeId, on);
      const messages = { on: `Dark Mode on for ${site}`, off: `Dark Mode off for ${site}`, already: `${site} is already dark`, light: `${site} will be dark when Flecha is` };
      flashIn(win, state ? messages[state] : 'Dark Mode isn’t available on this page');
    },

    toggleReader: async () => {
      const win = windowOf(caller());
      const chromeId = ctx.activeChromeTabId();
      const result = chromeId === undefined ? undefined : await toggleReader(chromeId);
      if (result === undefined) return flashIn(win, 'Reader Mode isn’t available on this page');
      if (result === 'none') return flashIn(win, 'No article found on this page');
      // The keys go to the page: Esc leaves the reader, the arrows scroll it.
      if (win !== undefined) await chrome.flechaPrivate?.focus?.('page', win);
    },

    // The sidebar's error badge: that tab, with DevTools open.
    showConsole: async (tabId: string) => {
      if (!store.state.tabs[tabId]) return;
      const from = caller();
      store.activate(ctx.view(), String(tabId));
      // DevTools opens on the active Chromium tab, so wait for the background to show this one.
      for (let i = 0; i < 20; i++) {
        const chromeId = ctx.liveTabId(tabId);
        const tab = chromeId !== undefined ? await chrome.tabs.get(chromeId).catch(() => undefined) : undefined;
        if (tab?.active) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!callAs(from, () => run('openDevTools', { console: true }))) flashIn(windowOf(from), t('Press {keys} for the console', { keys: displayKeys('Alt+CmdOrCtrl+I') }));
    },
  });

  return {
    localServers: () => servers.servers(),
    consoleErrors: () => consoleErrors(flechaIdFor),
    boostedHosts: () => boosts.boostedHosts(),
    signIn: () => signInKinds(flechaIdFor),
    getBoost,
    saveBoost,
    deleteBoost,
    cookieBannersLeft: () => Object.values(store.state.tabs).flatMap(({ id, url }) => (leftAlone(ctx.liveTabId(id), url) ? [id] : [])),
    canUndoTidy: tidy.canUndo,
    subtitling: () => subtitles.view(),
  };
}
