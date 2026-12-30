/**
 * Streaming sites Flecha can't play (lib/drm.ts): the sidebar says so once per site and session.
 * With "Open streaming sites in Safari" on, the page opens in Safari instead, and what it would
 * have taken here goes: a tab made for it closes, any other stays on the page it was on.
 */
import type { Store } from '../../shared/store';
import { drmSite } from '../lib/drm';
import { IS_MAC } from '../lib/shortcuts';
import { tabHistory } from '../lib/tabHistory';
import { isFlechinhaWindow } from '../native';

export interface DrmContext {
  store: Store;
  incognito: boolean;
  /** Whether pages take another way than direct, which Safari wouldn't. */
  relayed(): boolean;
  /** Opens an address in Safari; rejects, or is undefined, when Flecha can't. */
  openInSafari(url: string): Promise<void> | undefined;
  flechaTabId(chromeTabId: number): string | undefined;
  /** Closes a Flecha tab as the sidebar does: a pinned one stays, without its page. `backTo` is the tab to show then, the one it was opened from. */
  close(tabId: string, backTo?: string): void;
  /** The tab a coding agent is working in now. */
  agentTabId(): string | undefined;
  /** The sidebar's notice, with its button to Safari. */
  notice(windowId: number, site: string, url: string): void;
  flash(windowId: number, message: string): void;
}

/** While Flecha starts, tabs come back by themselves: that isn't someone asking for them. */
const STARTING = 5000;
let startedAt = 0;
chrome.runtime.onStartup.addListener(() => (startedAt = Date.now()));

const isWebPage = (url: string | undefined) => /^https?:/.test(url ?? '');

export function registerDrmSites(ctx: DrmContext) {
  const { store } = ctx;
  const noted = new Set<string>();
  /** Tabs being sent to Safari: their page can still move on meanwhile, which isn't another request. */
  const leaving = new Set<number>();

  /** Whether these sites go to Safari now. Not from incognito: Safari would keep what such a window is meant to forget. Nor while pages go through Tor or a proxy: Safari goes direct. */
  const sends = () => IS_MAC && !!store.state.openDrmInSafari && !ctx.incognito && !ctx.relayed() && Date.now() - startedAt > STARTING;

  const seen = async (tabId: number, url: string, committed: boolean) => {
    const site = drmSite(url, store.state.drmHosts);
    if (!site || leaving.has(tabId)) return;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab || leaving.has(tabId)) return;
    const flechaId = ctx.flechaTabId(tabId);
    if (sends() && !(flechaId && flechaId === ctx.agentTabId())) {
      leaving.add(tabId);
      try {
        const opened = ctx.openInSafari(url);
        if (opened) {
          await opened;
          ctx.flash(tab.windowId, `Opened ${site} in Safari`);
          return await leave(tabId, flechaId);
        }
      } catch {
        // Safari didn't open: the page stays, with the notice that says why it won't play, each time.
        noted.add(site);
        return ctx.notice(tab.windowId, site, url);
      } finally {
        leaving.delete(tabId);
      }
    }
    // Only once the page is there: a redirect can still take it somewhere else.
    if (!committed || noted.has(site) || !tab.active) return;
    noted.add(site);
    ctx.notice(tab.windowId, site, url);
  };

  /**
   * Takes a tab off the page that is now in Safari. It looks again after each step: a page asked
   * for from the address bar can't be stopped before it's there, and going back takes a moment.
   */
  async function leave(tabId: number, flechaId: string | undefined) {
    const isDrm = (url: string | undefined) => !!url && !!drmSite(url, store.state.drmHosts);
    for (let i = 0; i < 20; i++) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab || !(isDrm(tab.url) || isDrm(tab.pendingUrl))) return;
      if (isDrm(tab.url)) {
        const wentBack = (await tabHistory(tabId)).canGoBack && (await chrome.tabs.goBack(tabId).then(() => true, () => false));
        if (!wentBack) return close(tab, flechaId);
      } else if (isWebPage(tab.url)) await chrome.scripting.executeScript({ target: { tabId }, func: () => window.stop() }).catch(() => undefined);
      // A tab made for this page, with nothing in it yet.
      else return close(tab, flechaId);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async function close(tab: chrome.tabs.Tab, flechaId: string | undefined) {
    if (flechaId) return ctx.close(flechaId, tab.active && tab.openerTabId !== undefined ? ctx.flechaTabId(tab.openerTabId) : undefined);
    if (await isFlechinhaWindow(tab.windowId)) await chrome.tabs.remove(tab.id!).catch(() => undefined);
  }

  // Before it loads, so nothing of the site shows here; then once it's there, for those a redirect led to.
  chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId, url }) => void (frameId === 0 && seen(tabId, url, false)));
  chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => void (frameId === 0 && seen(tabId, url, true)));

  // Peek's page isn't a tab, and tells where it is in an event of its own, again each time it moves.
  const inPeek = new Map<number, string>();
  chrome.flechaPrivate?.onPeekChanged?.addListener(async (windowId, peek) => {
    if (!peek) return void inPeek.delete(windowId);
    const site = drmSite(peek.url, store.state.drmHosts);
    if (!site || !sends() || inPeek.get(windowId) === peek.url) return;
    inPeek.set(windowId, peek.url);
    try {
      const opened = ctx.openInSafari(peek.url);
      if (!opened) return;
      await opened;
      ctx.flash(windowId, `Opened ${site} in Safari`);
      await chrome.flechaPrivate.closePeek(windowId);
    } catch {
      ctx.notice(windowId, site, peek.url);
    }
  });
}
