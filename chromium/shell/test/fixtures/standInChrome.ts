/**
 * A stand-in for the parts of chrome.* that connection.ts uses, which remembers what was asked
 * of it. `other` is another extension's hold on a setting; events are fired with `fire`.
 */
export interface StandIn {
  /** What Chromium would send pages through: SCRIPT, when that depends on the page (see `way`). */
  proxy(): string;
  way(url: string): string;
  rules: Map<number, any>;
  scripts: Map<string, any>;
  settings: Record<string, unknown>;
  /** Tabs moved to an address, in order. */
  moved: Array<{ tab: number; url: string }>;
  forgotten: string[];
  /** The history. */
  visited: string[];
  /** Requests of the shell's own, with what they would have gone through. */
  asked: Array<{ url: string; through: string; key?: string }>;
  sent: any[];
  /** What was asked of the native host. */
  called: any[][];
  /** Called when browsing data is removed. */
  onForget?: () => unknown;
  other: Set<string>;
  /** The proxy it was started with, on the command line. */
  own?: unknown;
  tabs: Array<{ id: number; url: string; pendingUrl?: string; openerTabId?: number; title?: string; frames?: string[] }>;
  /** Tabs that don't leave their page when told to: it asks "Leave site?". */
  stays: Set<number>;
  /** Tabs loaded again. */
  reloaded: number[];
  /** Windows open, of this copy's. */
  windows: Array<{ id: number }>;
  /** Extensions installed. */
  extensions: Array<{ id: string; enabled: boolean; permissions: string[] }>;
  /** Leaves the shell's own requests without an answer until they are given up. */
  hang?: boolean;
  /** Has setting the proxy fail, once. */
  refuse?: boolean;
  /** Has setting rules fail. */
  noRules?: boolean;
  local: Record<string, any>;
  fire(name: string, ...args: any[]): any[];
  /** What the shell's code is given in place of the browser's own. */
  globals: { chrome: unknown; fetch: unknown; navigator: unknown };
}

export interface Asked {
  url: string;
  type?: string;
  initiator?: string;
  tabId?: number;
  /** The page it is for, when a frame in it asks. */
  top?: string;
}

/** Whether the rules set block a request: the one with the highest priority decides, and of two alike the one that allows. */
export function ruledOut(rules: StandIn['rules'], { url, type = 'main_frame', initiator, tabId = 1, top }: Asked): boolean {
  const host = (address: string | undefined) => (address && address !== 'null' ? new URL(address).hostname : '');
  const within = (name: string, domains?: string[]) => domains?.some((d) => name === d || name.endsWith(`.${d}`));
  const deciding = [...rules.values()].filter(
    ({ action, condition: c }) =>
      /^(block|allow)$/.test(action.type) &&
      (!c.resourceTypes || c.resourceTypes.includes(type)) &&
      (!c.regexFilter || new RegExp(c.regexFilter, 'i').test(url)) &&
      (!c.initiatorDomains || within(host(initiator), c.initiatorDomains)) &&
      (!c.topDomains || within(host(top), c.topDomains)) &&
      (!c.requestDomains || within(host(url), c.requestDomains)) &&
      !within(host(url), c.excludedRequestDomains) &&
      (!c.tabIds || c.tabIds.includes(tabId)) &&
      !c.excludedTabIds?.includes(tabId),
  );
  const rank = ({ action, priority = 1 }: any) => priority * 2 + (action.type === 'allow' ? 1 : 0);
  return deciding.sort((a, b) => rank(b) - rank(a))[0]?.action.type === 'block';
}

export const EXTENSION = 'chrome-extension://abdiaepfgbbhdjaecjipmaailijaaide/';

/** `kept`: the proxy setting the last run left. */
export function standIn({ local = {}, session = {}, incognito = false, version = 158, kept }: { local?: Record<string, any>; session?: Record<string, any>; incognito?: boolean; version?: number; kept?: unknown } = {}): StandIn {
  const listeners: Record<string, Set<(...args: any[]) => any>> = {};
  const event = (name: string) => {
    const set = (listeners[name] ??= new Set());
    return { addListener: (fn: any) => void set.add(fn), removeListener: (fn: any) => void set.delete(fn), hasListener: (fn: any) => set.has(fn) };
  };
  let mine: any = kept;
  const chromeState: StandIn = {
    proxy: () => (chromeState.other.has('proxy') ? 'ANOTHER EXTENSION' : chromeState.own ? 'RELAY' : !mine ? 'SYSTEM' : mine.mode === 'fixed_servers' ? (mine.rules.bypassList ? 'ONION NOWHERE' : 'RELAY') : /var kept/.test(mine.pacScript.data) ? 'SCRIPT' : 'HOLD'),
    way: (url) => {
      if (chromeState.proxy() !== 'SCRIPT') return chromeState.proxy();
      const script = new Function(`${mine.pacScript.data}; return FindProxyForURL`)();
      try {
        const way = script(url, new URL(url).hostname);
        return way === 'PROXY 127.0.0.1:1' ? 'NOWHERE' : /^PROXY/.test(way) ? 'RELAY' : 'DIRECT';
      } catch {
        return 'HOLD';
      }
    },
    rules: new Map(),
    scripts: new Map(),
    settings: {},
    moved: [],
    forgotten: [],
    visited: [],
    asked: [],
    sent: [],
    called: [],
    other: new Set(),
    tabs: [],
    stays: new Set(),
    reloaded: [],
    windows: [],
    extensions: [],
    local,
    fire: (name, ...args) => [...(listeners[name] ?? [])].map((fn) => fn(...args)),
    globals: { chrome: undefined, fetch: undefined, navigator: undefined },
  };
  const area = (store: Record<string, any>) => ({
    get: async (keys?: string | string[]) => (keys === undefined ? { ...store } : Object.fromEntries([keys].flat().filter((k) => k in store).map((k) => [k, structuredClone(store[k])]))),
    set: async (values: Record<string, any>) => void Object.assign(store, structuredClone(values)),
    remove: async (keys: string | string[]) => [keys].flat().forEach((k) => delete store[k]),
  });
  const level = (name: string, held: boolean) => (chromeState.other.has(name) ? 'controlled_by_other_extensions' : held ? 'controlled_by_this_extension' : 'controllable_by_this_extension');
  const setting = (name: string) => ({
    set: async ({ value }: any) => void (chromeState.settings[name] = value),
    clear: async () => void delete chromeState.settings[name],
    get: async () => ({ value: chromeState.other.has(name) ? undefined : chromeState.settings[name], levelOfControl: level(name, name in chromeState.settings) }),
    onChange: event(`${name}.onChange`),
  });
  const setRules = async ({ removeRuleIds = [], addRules = [] }: any) => {
    if (chromeState.noRules) throw new Error('Internal error while updating rules.');
    for (const id of removeRuleIds) chromeState.rules.delete(id);
    for (const rule of addRules) chromeState.rules.set(rule.id, rule);
  };
  const chrome = {
    extension: { inIncognitoContext: incognito },
    runtime: { id: 'abdiaepfgbbhdjaecjipmaailijaaide', getURL: (p: string) => `${EXTENSION}${p}`, onConnect: event('onConnect'), onMessage: event('onMessage') },
    proxy: {
      settings: {
        set: async ({ value }: any) => {
          if (chromeState.refuse) throw ((chromeState.refuse = false), new Error('refused'));
          mine = value;
        },
        clear: async () => void (mine = undefined),
        get: async () => ({ value: chromeState.other.has('proxy') ? { mode: 'direct' } : (chromeState.own ?? mine ?? { mode: 'system' }), levelOfControl: level('proxy', !!mine) }),
        onChange: event('proxy.onChange'),
      },
    },
    privacy: { network: { webRTCIPHandlingPolicy: setting('webrtc'), networkPredictionEnabled: setting('prediction') }, websites: { hyperlinkAuditingEnabled: setting('ping') } },
    storage: { local: area(local), session: area(session), onChanged: event('storage.onChanged') },
    declarativeNetRequest: { updateSessionRules: setRules, updateDynamicRules: setRules },
    scripting: {
      getRegisteredContentScripts: async ({ ids }: any = {}) => [...chromeState.scripts.values()].filter((s) => !ids || ids.includes(s.id)),
      registerContentScripts: async (scripts: any[]) => scripts.forEach((s) => chromeState.scripts.set(s.id, s)),
      updateContentScripts: async (scripts: any[]) => scripts.forEach((s) => chromeState.scripts.set(s.id, { ...chromeState.scripts.get(s.id), ...s })),
      unregisterContentScripts: async ({ ids }: any) => ids.forEach((id: string) => chromeState.scripts.delete(id)),
    },
    webRequest: { onBeforeRequest: event('onBeforeRequest'), onAuthRequired: event('onAuthRequired'), onHeadersReceived: event('onHeadersReceived'), onBeforeSendHeaders: event('onBeforeSendHeaders'), onResponseStarted: event('onResponseStarted'), onErrorOccurred: event('request.onErrorOccurred') },
    webNavigation: { onErrorOccurred: event('onErrorOccurred'), onCommitted: event('onCommitted'), onBeforeNavigate: event('onBeforeNavigate'), getAllFrames: async ({ tabId }: any) => [chromeState.tabs.find((t) => t.id === tabId)?.url, ...(chromeState.tabs.find((t) => t.id === tabId)?.frames ?? [])].map((url, frameId) => ({ frameId, url })) },
    tabs: {
      query: async () => chromeState.tabs.map((t) => ({ ...t })),
      get: async (id: number) => chromeState.tabs.find((t) => t.id === id),
      update: async (id: number, { url }: any) => {
        chromeState.moved.push({ tab: id, url });
        const tab = chromeState.tabs.find((t) => t.id === id);
        if (tab && !chromeState.stays.has(id)) Object.assign(tab, { url, pendingUrl: undefined, frames: undefined });
      },
      reload: async (id: number) => void chromeState.reloaded.push(id),
      remove: async (ids: number | number[]) => void (chromeState.tabs = chromeState.tabs.filter((t) => ![ids].flat().includes(t.id))),
      onCreated: event('tabs.onCreated'),
      onRemoved: event('tabs.onRemoved'),
      onReplaced: event('tabs.onReplaced'),
    },
    windows: { create: async () => ({}), getAll: async () => chromeState.windows, onCreated: event('windows.onCreated'), onRemoved: event('windows.onRemoved') },
    browsingData: { remove: async (options: any, what: any) => (what?.serviceWorkers ? void chromeState.called.push(['forgetWorkers', options.origins]) : chromeState.onForget?.()) },
    management: { getAll: async () => chromeState.extensions, onInstalled: event('management.onInstalled'), onUninstalled: event('management.onUninstalled'), onEnabled: event('management.onEnabled'), onDisabled: event('management.onDisabled') },
    history: { search: async () => chromeState.visited.map((url) => ({ url })), onVisited: event('history.onVisited'), deleteUrl: async ({ url }: any) => void chromeState.forgotten.push(url) },
    flechaPrivate: { runInRegularProfile: async () => {}, closePeek: async (id: number) => void chromeState.called.push(['closePeek', id, chromeState.proxy()]) },
  };
  chromeState.globals = {
    chrome,
    fetch: async (url: string, init?: any) => {
      const through = chromeState.way(String(url));
      chromeState.asked.push({ url: String(url), through, key: init?.headers?.['x-flecha-key'] });
      // The shell's own requests are under its rules like any other.
      if (ruledOut(chromeState.rules, { url: String(url), type: 'xmlhttprequest', initiator: EXTENSION, tabId: -1 })) throw new Error('ERR_BLOCKED_BY_CLIENT');
      if (chromeState.hang) await new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('given up'))));
      if (through !== 'RELAY') throw new Error('ERR_NAME_NOT_RESOLVED');
      return { ok: true, json: async () => ({ route: 'normal', way: 'Tor', tor: true, exit: 'tor', state: 'ready' }) };
    },
    navigator: { userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36` },
  };
  return chromeState;
}
