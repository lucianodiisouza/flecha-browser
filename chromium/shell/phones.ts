/**
 * Phones in a tab, the background's side: opening the Phones page (phones.html), sending the page
 * in front to a phone, and passing on what that page asks of the native host. The picture and the
 * touches don't come through here: the page connects to the host itself, with a ticket.
 */
import { webPage } from '../shared/phones';
import type { HostMethods } from '../native-host/protocol';
import { otherWay } from './connection';
import { broadcastEach, callAs, caller, flashIn, handle, windowOf, type Page } from './hub';
import { mayAsk } from './tailscale';

export interface PhonesContext {
  /** The native host; none in incognito windows, which have no phones. */
  host?: <K extends keyof HostMethods>(method: K, ...params: Parameters<HostMethods[K]>) => Promise<ReturnType<HostMethods[K]>>;
  /** Opens a tab in the Space of the window that asks, with a row in its sidebar: it can be pinned and split. */
  open(address: string): void;
}

/** A phone has a network of its own: what is open here through Tor, a proxy or what Tailscale keeps to some tabs stays here. */
const mayGo = (url: string) => !otherWay() && mayAsk(new URL(url).hostname);

const page = () => chrome.runtime.getURL('phones.html');
const addressOf = (tab: chrome.tabs.Tab) => tab.pendingUrl ?? tab.url ?? '';
const isPhones = (tab: chrome.tabs.Tab) => addressOf(tab).split('#')[0] === page();
/** A tab that shows a phone, not the list of them. */
const isPhone = (tab: chrome.tabs.Tab) => isPhones(tab) && addressOf(tab).includes('#');

export function registerPhones({ host, open }: PhonesContext) {
  /** The page waiting for a phone to be picked, for the next Phones page to ask. */
  let waiting: string | undefined;

  const ask: NonNullable<PhonesContext['host']> = (method, ...params) => {
    if (!host) throw new Error('Phones aren’t available in incognito windows');
    return host(method, ...params);
  };

  async function show(tab: chrome.tabs.Tab) {
    await chrome.tabs.update(tab.id!, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  /** The list of phones: the tab that shows it already, or a new one in `from`'s window. */
  async function openList(from: Page | undefined) {
    const tab = (await chrome.tabs.query({})).find((tab) => isPhones(tab) && !isPhone(tab));
    if (tab) await show(tab);
    else callAs(from, () => open(page()));
  }

  /** The tabs on screen in a window: the active one, and the other half of its split. */
  async function onScreen(windowId: number | undefined) {
    const tabs = await chrome.tabs.query(windowId === undefined ? { lastFocusedWindow: true } : { windowId });
    const active = tabs.find((tab) => tab.active);
    const split = active?.splitViewId ?? -1;
    return { tabs, shown: tabs.filter((tab) => tab === active || (split >= 0 && tab.splitViewId === split)) };
  }

  const tellPhones = (url: string, tabId?: number) => broadcastEach('phones:visit', (to) => (to.tabId !== undefined && (tabId === undefined || to.tabId === tabId) ? [url] : undefined));

  handle({
    openPhones: async () => {
      const from = caller();
      if (!host) return flashIn(windowOf(from), 'Phones aren’t available in incognito windows');
      await openList(from);
    },

    /** The page in front, on the phone: the one beside it, else the last one looked at, else one to pick. */
    openOnPhone: async () => {
      const from = caller();
      if (!host) return flashIn(windowOf(from), 'Phones aren’t available in incognito windows');
      const { shown } = await onScreen(windowOf(from));
      const url = shown.map((tab) => webPage(addressOf(tab))).find(Boolean)?.href;
      if (!url) return flashIn(windowOf(from), 'Only web pages open on a phone');
      if (!mayGo(url)) return flashIn(windowOf(from), 'The phone doesn’t use this connection, so the page stays here');
      const phones = (await chrome.tabs.query({})).filter(isPhone).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
      const beside = shown.find(isPhone);
      const phone = beside ?? phones[0];
      if (phone) {
        tellPhones(url, phone.id);
        if (!beside) await show(phone);
        return;
      }
      waiting = url;
      await openList(from);
      tellPhones(url);
    },

    'phones:list': () => ask('phones'),
    'phones:start': (id: string) => ask('startPhone', String(id)),
    'phones:stop': (id: string) => ask('stopPhone', String(id)),
    'phones:fetch-scrcpy': () => {
      // The helper fetches it by itself, around Tor and the proxies of Settings › Connection.
      const way = otherWay();
      if (way) throw new Error(`${way} doesn’t cover this download. Choose Direct in Settings › Connection for it, then try again.`);
      return ask('fetchScrcpy');
    },
    'phones:ticket': (id: string) => ask('phoneTicket', String(id)),
    /** The page that was waiting for a phone, once. */
    'phones:waiting': () => {
      const url = waiting;
      waiting = undefined;
      return url;
    },
    /** The web page beside a phone's tab, or the last one looked at in its window. */
    'phones:page-beside': async () => {
      const tabId = caller()?.tabId;
      if (tabId === undefined) return undefined;
      const { windowId } = await chrome.tabs.get(tabId);
      const { tabs, shown } = await onScreen(windowId);
      const recent = tabs.filter((tab) => !shown.includes(tab)).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
      return [...shown, ...recent].map((tab) => webPage(addressOf(tab))?.href).find((url) => url && mayGo(url));
    },
  });
}
