/**
 * Flecha's developer features in the Chromium shell: Boosts, Environments, local dev servers,
 * the responsive view and console error badges, and the ad blocker. Each lives in
 * features/*.ts; this wires them to the Store and the hub.
 *
 * The feature modules add their Chromium listeners as they are imported, in the background's
 * first turn, so an event that wakes the background (a page loading, a console error) isn't lost.
 */
import type { SignInKind, WindowView } from '../shared/types';
import type { Store } from '../shared/store';
import type { LocalServer } from '../shared/types';
import type { BoostKind } from './lib/boostFiles';
import { describe as describeEnvironment } from './lib/environments';
import { navigateTab } from './lib/navigate';
import { displayKeys } from './lib/shortcuts';
import { broadcast, callAs, caller, flashIn, handle, run, windowOf } from './hub';
import * as boosts from './features/boosts';
import { consoleErrors, watchConsoleErrors } from './features/consoleErrors';
import { watchLocalServers } from './features/localServers';
import { responsive } from './features/responsive';
import { setAdBlocking } from './features/adblock';
import { applePasswords, fillCode, fillPassword, peekPromoted, signInKinds, sitePasswordsPage, suggestPassword, watchSignInFields } from './features/passwordFill';
import { showPasswordMenu } from './features/passwordMenu';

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
}

/** What the background's uiState() reads from the features. */
export interface Features {
  localServers(): LocalServer[];
  consoleErrors(): Record<string, number>;
  boostedHosts(): string[];
  signIn(): Record<string, SignInKind>;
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

  // ---- local dev servers ----
  const servers = watchLocalServers(() => ctx.broadcastState());

  // ---- console errors ----
  watchConsoleErrors(() => ctx.broadcastState());

  // ---- passwords: the key in the address bar, and the right-click menu, follow the page ----
  watchSignInFields(() => {
    void showPasswordMenu();
    ctx.broadcastState();
  });

  // ---- responsive view ----
  const phone = responsive(ctx);

  // ---- ad blocker: follows state.adBlock, whoever changes it (Settings, the tour) ----
  const adBlockOn = () => store.state.adBlock !== false;
  void setAdBlocking(adBlockOn());

  store.onChange(() => {
    phone.sync();
    void setAdBlocking(adBlockOn());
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
    openBoostsFolder: () => boosts.openPage(),
    'settings:open-boosts': () => boosts.openPage(),
    'boosts:list': () => boosts.list(),
    'boosts:get': (name: string) => boosts.get(String(name)),
    'boosts:create': async (host: string, kind: BoostKind) => {
      const name = await boosts.create(String(host), kind);
      if (name) boostsChanged();
      return name;
    },
    'boosts:save': async (name: string, code: string, build?: boosts.CompiledBoost) => {
      const saved = await boosts.save(String(name), String(code), { build: build && typeof build === 'object' ? build : undefined });
      if (saved) boostsChanged();
      return saved;
    },
    'boosts:delete': async (name: string) => {
      await boosts.remove(String(name));
      boostsChanged();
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
    fillCode: (code: string, tabId?: number) => fillCode(tabId ?? ctx.activeChromeTabId(), String(code)),
    peekPromoted: (windowId?: number) => peekPromoted(windowId),
    sitePasswords: () => ctx.openTab(sitePasswordsPage(store.activeTabOf(ctx.view())?.url)),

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
      if (!callAs(from, () => run('openDevTools', { console: true }))) flashIn(windowOf(from), `Press ${displayKeys('Alt+CmdOrCtrl+I')} for the console`);
    },
  });

  return {
    localServers: () => servers.servers(),
    consoleErrors: () => consoleErrors(flechaIdFor),
    boostedHosts: () => boosts.boostedHosts(),
    signIn: () => signInKinds(flechaIdFor),
  };
}
