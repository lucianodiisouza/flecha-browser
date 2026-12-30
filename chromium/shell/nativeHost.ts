/**
 * The shell's side of Flecha's native messaging host (chromium/native-host): importing from
 * other browsers, reading the Electron spike's state, and the agent bridge for coding agents.
 *
 * The host reads files and serves MCP on 127.0.0.1; this side adds imports to the Store and
 * runs agents' tool calls on real tabs with chrome.tabs and chrome.debugger. The port to the
 * host opens on first use and stays open while the agent bridge is on or a phone is in use (which
 * also keeps the background awake); otherwise it closes after a minute of quiet.
 *
 * A release app registers the host it carries on every launch (patch 0054); a dev build
 * needs chromium/scripts/install-native-host.sh.
 */
import type { DetectedBrowser, HistoryEntry, ImportResult, UiState } from '../shared/types';
import type { Store } from '../shared/store';
import type { AgentPeer, AgentResult, AgentTab, AgentToolName } from '../shared/agentTools';
import { FIND_WEBSTORE_BUTTON, extensionId } from '../shared/webstore';
import { fail, text } from '../shared/agentResult';
import { applyBrowserImport, type ImportCookie } from '../shared/importApply';
import { siteBoostName, visibleCode } from './lib/boostFiles';
import type { BoostFile } from './features/boosts';
import type { AskOptions } from './lib/tabManager';
import type { CompiledBoost } from '../shared/compileBoost';
import { HOST_NAME, type HostMethods, type ToHost, type ToShell } from '../native-host/protocol';
import { researchTools, type AgentRun } from './agentResearch';
import { agentSessions } from './agentSessions';
import type { ConnectionPlan, ConnectionStatus } from '../shared/connection';
import { broadcast, handle } from './hub';
import { hold, release } from './features/debuggee';
import { nameImport } from './lib/hostNames';
import { agentKey } from './lib/agentKeys';
import { NO_PEER } from './lib/agentSessions';
import type { BackupHost } from './lib/spacesBackup';
import { isBrowserPage, resolveInput } from './lib/url';

export interface NativeHostContext {
  store: Store;
  /** The view of the window the agent works in: the one in front. */
  view(): import('../shared/types').WindowView;
  /** Sends every page the new state (the sidebar shows what an agent is doing). */
  broadcastState(): void;
  /** Saves a boost and applies it, as the Boosts page does. */
  saveBoost(name: string, code: string, build?: CompiledBoost): Promise<BoostFile | undefined>;
  getBoost(name: string): Promise<BoostFile | undefined>;
  deleteBoost(name: string): Promise<void>;
  /** Sends an event to the sidebar of the window in front. */
  toFrontWindow(name: string, ...args: unknown[]): void;
  /** Settings › Connection (connection.ts), which needs the host while pages go through its relay. */
  connection: {
    plan(): ConnectionPlan | undefined;
    status(status: ConnectionStatus): void;
    gone(why: string): void;
  };
  tabs: {
    /** Opens an address in a new Flecha tab, as the command bar does; returns its id. */
    open(url: string, background: boolean): string;
    /** The Chromium tab showing a Flecha tab, opened (in the background) if it has none yet. */
    chromeTab(tabId: string): Promise<number | undefined>;
    activate(tabId: string): void;
    /** `keep`: it can be found in the archive afterwards. */
    close(tabId: string, keep?: boolean): void;
  };
}

const BROWSER_PAGE = 'This is a page of the browser itself, which agents can’t work on';
/**
 * Goes before every script an agent runs, since the page may still change between the last look
 * at its address and the script. It has no value of its own, and nothing a page could redefine.
 */
const NOT_IN_BROWSER_PAGE = `switch (location.protocol) { case 'chrome:': case 'chrome-untrusted:': case 'chrome-extension:': case 'devtools:': throw new Error(${JSON.stringify(BROWSER_PAGE)}); }`;

/** How much code there is, for a question about it. */
const lines = (code: unknown) => {
  const count = String(code).split('\n').length;
  return `${count} ${count === 1 ? 'line' : 'lines'}`;
};

const NOT_INSTALLED =
  'Flecha’s helper isn’t registered, so it can’t import from other browsers or run the agent bridge. Quit and reopen Flecha to register it. Building Flecha yourself? Run chromium/scripts/install-native-host.sh.';
const IDLE_CLOSE = 60_000;
/** How long the agent bridge waits before starting the host again, doubling up to a minute. */
const RETRY_FIRST = 2_000;
const RETRY_MAX = 60_000;

/** Chromium's reasons for not starting a host at all (native_message_process_host.cc), as opposed to one that stopped. */
const isMissing = (reason: string) => /host not found|host is forbidden|invalid native messaging host/i.test(reason);

/** Rejects again with a reason to show in Settings. */
function explain(err: unknown): never {
  const message = String(err instanceof Error ? err.message : err);
  throw new Error(isMissing(message) ? NOT_INSTALLED : message);
}

export function registerNativeHost(ctx: NativeHostContext) {
  const { store } = ctx;

  // ---- the port ---------------------------------------------------------------

  let port: chrome.runtime.Port | undefined;
  let nextCall = 1;
  const calls = new Map<number, { resolve(value: unknown): void; reject(err: Error): void }>();
  const chunks = new Map<number, string[]>();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let sentAgent = '';
  /** Why the host last failed, for Settings; cleared once it answers. */
  let hostError: string | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = RETRY_FIRST;
  /** A phone is open, or was started by Flecha: the host stays for it. */
  let phonesBusy = false;

  /** Tells the sidebar and an open Settings page that the host or bridge changed. */
  function changed() {
    ctx.broadcastState();
    broadcast('settings:changed');
  }

  function setHostError(error: string | undefined) {
    if (error === hostError) return;
    hostError = error;
    changed();
  }

  function connect() {
    if (port) return port;
    const p = chrome.runtime.connectNative(HOST_NAME);
    port = p;
    sentAgent = '';
    p.onMessage.addListener((message: ToShell) => receive(message));
    // A new host knows nothing yet.
    const plan = ctx.connection.plan();
    if (plan) p.postMessage({ type: 'connection', plan } satisfies ToHost);
    p.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message ?? 'The helper stopped';
      if (port === p) port = undefined;
      endpoint = undefined;
      phonesBusy = false;
      for (const call of calls.values()) call.reject(new Error(reason));
      calls.clear();
      chunks.clear();
      console.warn('Flecha shell: native host disconnected:', reason);
      hostError = isMissing(reason) ? NOT_INSTALLED : `Flecha’s helper stopped: ${reason}`;
      changed();
      // Its relay went with it: pages are held from here on.
      ctx.connection.gone(hostError);
      const relayed = !!ctx.connection.plan();
      // The bridge and the relay should stay up while they're on: start the host again, a little later each time.
      if (store.state.agent?.enabled || relayed) {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          sentAgent = '';
          syncAgent();
          if (ctx.connection.plan()) connect();
        }, relayed ? retryDelay / 4 : retryDelay);
        retryDelay = Math.min(retryDelay * 2, RETRY_MAX);
      }
    });
    return p;
  }

  /** Work that lasts longer than its messages (a site being saved, waiting for its server). */
  let kept = 0;
  function keep() {
    kept++;
    return () => {
      kept--;
      touch();
    };
  }

  /** Closes the port after a quiet minute, unless the agent bridge or a phone needs it. */
  function touch() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!store.state.agent?.enabled && !phonesBusy && !ctx.connection.plan() && !calls.size && !kept) {
        port?.disconnect();
        port = undefined;
      }
    }, IDLE_CLOSE);
  }

  function post(message: ToHost) {
    connect().postMessage(message);
    touch();
  }

  function call<K extends keyof HostMethods>(method: K, ...params: Parameters<HostMethods[K]>): Promise<ReturnType<HostMethods[K]>> {
    return new Promise((resolve, reject) => {
      const id = nextCall++;
      calls.set(id, { resolve: resolve as (value: unknown) => void, reject });
      try {
        post({ type: 'call', id, method, params });
      } catch (err) {
        calls.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function receive(message: ToShell) {
    touch();
    retryDelay = RETRY_FIRST;
    if (message.type === 'chunk') {
      const parts = chunks.get(message.id) ?? [];
      parts[message.index] = message.data;
      chunks.set(message.id, parts);
      if (parts.filter((p) => p !== undefined).length < message.total) return;
      chunks.delete(message.id);
      return receive(JSON.parse(parts.join('')) as ToShell);
    }
    if (message.type === 'reply') {
      setHostError(undefined);
      const pending = calls.get(message.id);
      calls.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error));
      else pending?.resolve(message.value);
    } else if (message.type === 'agent') {
      endpoint = message.endpoint;
      hostError = message.error ? `The agent bridge couldn’t start: ${message.error}` : undefined;
      if (message.error) console.error('Flecha shell: agent bridge failed:', message.error);
      changed();
    } else if (message.type === 'phones') {
      phonesBusy = message.busy;
    } else if (message.type === 'connection') {
      ctx.connection.status(message.status);
    } else if (message.type === 'tool') {
      void runTool(message.name as AgentToolName, message.args ?? {}, message.peer ?? NO_PEER).then((result) => {
        try {
          post({ type: 'toolResult', id: message.id, result });
        } catch {
          // The host went away; the agent's request went with it.
        }
      });
    }
  }

  // ---- importing --------------------------------------------------------------

  /**
   * Chromium's history API can add a page but not when it was visited or its title, so
   * imported pages count as visited now; the address bar still finds them.
   */
  const history = {
    async merge(entries: HistoryEntry[]) {
      const urls = [...new Set(entries.filter((e) => /^https?:/.test(e.url)).map((e) => e.url))];
      // Oldest first, so the most recent visit ends up newest.
      urls.reverse();
      for (let i = 0; i < urls.length; i += 50) {
        await Promise.all(urls.slice(i, i + 50).map((url) => chrome.history.addUrl({ url }).catch(() => undefined)));
      }
      return urls.length;
    },
  };

  /**
   * Into the default cookie jar, so the sites are signed in outside Spaces with separate
   * cookies. A cookie Chromium won't take (a malformed one, say) is skipped.
   */
  const cookies = {
    async set(list: ImportCookie[]) {
      let set = 0;
      for (let i = 0; i < list.length; i += 100) {
        const results = await Promise.all(
          list.slice(i, i + 100).map((c) =>
            chrome.cookies
              .set({
                url: `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path}`,
                // A host-only cookie is set without a domain, or Chromium would share it with subdomains.
                domain: c.domain.startsWith('.') ? c.domain : undefined,
                name: c.name,
                value: c.value,
                path: c.path,
                secure: c.secure,
                httpOnly: c.httpOnly,
                sameSite: c.sameSite,
                expirationDate: c.expires,
                partitionKey: c.partitionSite ? { topLevelSite: c.partitionSite } : undefined,
              })
              .then((cookie) => !!cookie, () => false),
          ),
        );
        set += results.filter(Boolean).length;
      }
      return set;
    },
  };

  handle({
    detectBrowsers: async (): Promise<DetectedBrowser[]> => {
      try {
        return await call('detectBrowsers');
      } catch (err) {
        // Settings › Import says why from hostError; the tour just shows none.
        console.warn('Flecha shell: no browsers to import from:', err);
        return [];
      }
    },
    importBrowser: async (id: string): Promise<ImportResult> => {
      try {
        return await applyBrowserImport(nameImport(await call('readBrowser', String(id))), store, history, cookies);
      } catch (err) {
        const message = String(err instanceof Error ? err.message : err);
        const missing = isMissing(message);
        return { spaces: 0, bookmarks: 0, history: 0, cookies: 0, warnings: [missing ? NOT_INSTALLED : message] };
      }
    },
    /** Only the cookies, so trying again after a refused keychain prompt doesn't add the bookmarks twice. */
    importBrowserCookies: async (id: string): Promise<ImportResult> => {
      try {
        return await applyBrowserImport(await call('readBrowser', String(id), true), store, history, cookies);
      } catch (err) {
        const message = String(err instanceof Error ? err.message : err);
        return { spaces: 0, bookmarks: 0, history: 0, cookies: 0, warnings: [isMissing(message) ? NOT_INSTALLED : message] };
      }
    },
    /** A bookmarks file exported from any browser as HTML, by its text, into a Space of its own. */
    importBookmarksFile: async (html: string, fileName?: string): Promise<ImportResult> => {
      try {
        return await applyBrowserImport(nameImport(await call('readBookmarksHtml', String(html), fileName)), store, history, cookies);
      } catch (err) {
        const message = String(err instanceof Error ? err.message : err);
        return { spaces: 0, bookmarks: 0, history: 0, cookies: 0, warnings: [isMissing(message) ? NOT_INSTALLED : message] };
      }
    },
    /** The Electron spike's saved state as text, or undefined when there's none or no helper. */
    'nativeHost:flechaState': async () => call('readFlechaState').catch(() => undefined),
  });

  // ---- the agent bridge ---------------------------------------------------------

  let endpoint: string | undefined;
  let activity: { tabId?: string; action: string; at: number; sessionId?: string } | undefined;
  /** The session whose tool started last: what a tool says it does comes before anything it waits for. */
  let acting: string | undefined;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;

  /** Starts, stops or re-keys the bridge whenever Settings change it. */
  function syncAgent() {
    const agent = store.state.agent;
    const wanted = JSON.stringify({ enabled: !!agent?.enabled, token: agent?.token ?? '' });
    if (wanted === sentAgent) return;
    // Nothing to stop if the host isn't running.
    if (!agent?.enabled && !port) {
      sentAgent = wanted;
      return;
    }
    sentAgent = wanted;
    if (!agent?.enabled) clearTimeout(retryTimer);
    try {
      post({ type: 'agent', enabled: !!agent?.enabled, token: agent?.token ?? '' });
    } catch (err) {
      console.warn('Flecha shell: no agent bridge:', err);
      setHostError(NOT_INSTALLED);
    }
  }
  store.onChange(syncAgent);
  syncAgent();

  function showActivity(tabId: string | undefined, action: string) {
    activity = { tabId, action, at: Date.now(), sessionId: acting };
    ctx.broadcastState();
    // Drop the "busy" highlight once the agent has been quiet for a moment.
    clearTimeout(activityTimer);
    activityTimer = setTimeout(() => ctx.broadcastState(), 4000);
  }

  function listTabs(): AgentTab[] {
    const visible = new Set(store.visibleTabIds(ctx.view()));
    const tabs: AgentTab[] = [];
    const add = (id: string, space: string, zone: AgentTab['zone']) => {
      const tab = store.state.tabs[id];
      if (tab) tabs.push({ id, title: tab.customTitle || tab.title, url: tab.url, space, zone, active: visible.has(id) });
    };
    // Shared favorites are in no Space; a Space's own favorites are listed with it.
    for (const id of store.state.favorites) add(id, '', 'favorites');
    for (const space of store.state.spaces) {
      for (const id of store.allTabIds(space)) {
        if (store.state.favorites.includes(id)) continue;
        add(id, space.name, space.favorites?.includes(id) ? 'favorites' : space.today.includes(id) ? 'today' : 'pinned');
      }
    }
    return tabs;
  }

  const sessions = agentSessions({
    store,
    broadcastState: () => ctx.broadcastState(),
    closeTabs: (ids) => ids.forEach((id) => ctx.tabs.close(id)),
    openTab: (url) => void ctx.tabs.open(url, false),
  });

  const runTool = (name: AgentToolName, args: Record<string, any>, peer: AgentPeer): Promise<AgentResult> =>
    sessions.run(peer, name, args, store.activeTabOf(ctx.view())?.id, async (run) => {
      try {
        acting = peer.id;
        return await tools[name](args, run);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    });

  /** The tool's tab (the active one by default) with its Chromium tab, after telling the sidebar. */
  async function target(id: string | undefined, action: string) {
    const tabId = id ?? store.activeTabOf(ctx.view())?.id;
    if (!tabId || !store.state.tabs[tabId]) throw new Error(id ? `No tab with id ${id}` : 'There is no active tab');
    showActivity(tabId, action);
    const chromeId = await ctx.tabs.chromeTab(tabId);
    if (chromeId === undefined) throw new Error(`Tab ${tabId} couldn’t be opened`);
    return { tabId, chromeId };
  }

  /** Runs `fn` with a page drawing as if it were in front, also in a tab that isn't on screen, and only for that long. */
  async function awake<T>(chromeId: number, fn: () => Promise<T>): Promise<T> {
    await debug(chromeId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
    try {
      return await fn();
    } finally {
      await debug(chromeId, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    }
  }

  /** The tabs being read, with when each was last gone to: at its opening, unless you went to it since. */
  const untouched = new Map<string, number | undefined>();
  /** Closes a tab that was read, unless you went to it or put it elsewhere than in Today: then it is yours to close. */
  function closeRead(tabId: string) {
    const since = untouched.get(tabId);
    untouched.delete(tabId);
    if (store.state.tabs[tabId]?.lastActive === since && store.locate(tabId)?.zone === 'today') ctx.tabs.close(tabId, false);
  }

  const research = researchTools({
    engine: () => store.state.searchEngine,
    service: () => store.state.agent?.search,
    open: async (url, run) => {
      const tabId = ctx.tabs.open(url, true);
      untouched.set(tabId, store.state.tabs[tabId]?.lastActive);
      run.opens(tabId, url);
      const chromeId = await ctx.tabs.chromeTab(tabId);
      if (chromeId === undefined) closeRead(tabId);
      return chromeId === undefined ? undefined : { tabId, chromeId };
    },
    close: closeRead,
    evaluate,
  });

  /** Brings a tab on screen and waits for Chromium to show it. */
  async function bringForward(tabId: string, chromeId: number) {
    ctx.tabs.activate(tabId);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !(await chrome.tabs.get(chromeId)).active) await wait(50);
  }

  let question: { id: number; answer(yes: boolean): void } | undefined;
  let nextQuestion = 1;
  handle({ 'agent:answer': (id: number, response: number) => void (question?.id === id && question.answer(response === 0)) });

  /** Asks the person in the window in front; says why not, unless they press the first button. */
  async function askPerson(options: Pick<AskOptions, 'message' | 'detail' | 'code' | 'buttons'>, timeoutMs: unknown): Promise<string | undefined> {
    if (question) return 'Flecha is already asking about another boost; wait for that answer first';
    const id = nextQuestion++;
    const outcome = await new Promise<boolean | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), Math.min(Math.max(Number(timeoutMs) || 120000, 1000), 300000));
      question = {
        id,
        answer: (yes) => {
          clearTimeout(timer);
          resolve(yes);
        },
      };
      ctx.toFrontWindow('agent:ask', id, { ...options, defaultId: 1, cancelId: 1 } satisfies AskOptions);
    });
    question = undefined;
    if (outcome) return undefined;
    if (outcome === undefined) ctx.toFrontWindow('agent:ask-over', id);
    return outcome === undefined ? 'Nobody answered Flecha’s question, so nothing changed' : 'The person said no, so nothing changed';
  }

  const tools: Record<AgentToolName, (args: Record<string, any>, run: AgentRun) => Promise<AgentResult>> = {
    read_pages: async (args, run) => {
      showActivity(undefined, `reading ${args.urls.length} pages`);
      return research.read_pages(args as Parameters<typeof research.read_pages>[0], run);
    },
    web_search: async (args, run) => {
      showActivity(undefined, 'searching the web');
      return research.web_search(args as Parameters<typeof research.web_search>[0], run);
    },
    list_tabs: async () => {
      showActivity(undefined, 'listing tabs');
      return text(listTabs());
    },
    open_tab: async ({ url, background }) => {
      if (isBrowserPage(resolveInput(String(url), store.state.searchEngine))) return fail(BROWSER_PAGE);
      const tabId = ctx.tabs.open(String(url), !!background);
      showActivity(tabId, 'opening a tab');
      const chromeId = await ctx.tabs.chromeTab(tabId);
      if (chromeId !== undefined) await settle(chromeId);
      const tab = chromeId !== undefined ? await chrome.tabs.get(chromeId).catch(() => undefined) : undefined;
      return text({ tabId, url: tab?.pendingUrl || tab?.url || url });
    },
    activate_tab: async ({ tabId }) => {
      if (!store.state.tabs[tabId]) return fail(`No tab with id ${tabId}`);
      ctx.tabs.activate(tabId);
      showActivity(tabId, 'switching tab');
      return text('ok');
    },
    close_tab: async ({ tabId }) => {
      if (!store.state.tabs[tabId]) return fail(`No tab with id ${tabId}`);
      showActivity(tabId, 'closing a tab');
      ctx.tabs.close(tabId);
      return text('ok');
    },
    navigate: async ({ tabId, url, action }) => {
      if (url && isBrowserPage(resolveInput(String(url), store.state.searchEngine))) return fail(BROWSER_PAGE);
      const t = await target(tabId, url ? `opening ${url}` : (action ?? 'navigating'));
      if (url) await chrome.tabs.update(t.chromeId, { url: resolveInput(String(url), store.state.searchEngine) });
      else if (action === 'back') await chrome.tabs.goBack(t.chromeId).catch(() => undefined);
      else if (action === 'forward') await chrome.tabs.goForward(t.chromeId).catch(() => undefined);
      else if (action === 'reload') await chrome.tabs.reload(t.chromeId);
      await settle(t.chromeId);
      const tab = await chrome.tabs.get(t.chromeId);
      return text({ url: tab.url, title: tab.title });
    },
    read_page: async ({ tabId, format = 'text', maxChars = 40000 }) => {
      const t = await target(tabId, 'reading the page');
      const code = {
        text: 'document.body?.innerText ?? ""',
        html: 'document.documentElement.outerHTML',
        links: '[...document.links].map((a) => `${a.innerText.trim().slice(0, 80)} -> ${a.href}`).join("\\n")',
      }[format as 'text' | 'html' | 'links'];
      if (!code) return fail(`Unknown format ${format}`);
      const content = String(await evaluate(t.chromeId, code));
      const tab = await chrome.tabs.get(t.chromeId);
      return text(`# ${tab.title}\n${tab.url}\n\n${content.slice(0, maxChars)}`);
    },
    screenshot: async ({ tabId }) => {
      const t = await target(tabId, 'taking a screenshot');
      const shot = await awake(t.chromeId, async () => {
        await wait(300);
        return (await debug(t.chromeId, 'Page.captureScreenshot', { format: 'png' })) as { data: string };
      });
      return { content: [{ type: 'image', data: await shrink(shot.data, 1280), mimeType: 'image/png' }] };
    },
    console_logs: async ({ tabId, level, limit = 50 }) => {
      const t = await target(tabId, 'reading the console');
      await attachToPage(t.chromeId);
      const entries = (consoleLogs.get(t.chromeId) ?? []).filter((e) => !level || e.level === level);
      return text(entries.slice(-limit).map((e) => `[${e.level}] ${e.message}${e.source ? `  (${e.source})` : ''}`).join('\n') || '(no messages)');
    },
    click: async ({ tabId, selector }) => {
      const t = await target(tabId, `clicking ${selector}`);
      await bringForward(t.tabId, t.chromeId);
      const point = (await evaluate(t.chromeId, centerOf(String(selector)))) as { x: number; y: number } | undefined;
      if (!point) return fail(`No visible element matches ${selector}`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await debug(t.chromeId, 'Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
      }
      await settle(t.chromeId);
      return text({ clicked: selector, url: (await chrome.tabs.get(t.chromeId)).url });
    },
    type: async ({ tabId, selector, text: value, clear, submit }) => {
      const t = await target(tabId, `typing into ${selector ?? 'the page'}`);
      await bringForward(t.tabId, t.chromeId);
      if (selector) {
        const found = await evaluate(
          t.chromeId,
          `(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return false;
            el.scrollIntoView({ block: 'center' });
            el.focus();
            if (${!!clear} && 'value' in el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
            // A rich text editor has no value: what it holds is selected, so the text takes its place.
            else if (${!!clear} && el.isContentEditable) getSelection().selectAllChildren(el);
            return true;
          })()`,
        );
        if (!found) return fail(`No element matches ${selector}`);
      }
      await debug(t.chromeId, 'Input.insertText', { text: String(value) });
      if (submit) await pressKey(t.chromeId, 'Enter');
      await settle(t.chromeId);
      return text('ok');
    },
    press_key: async ({ tabId, key }) => {
      const t = await target(tabId, `pressing ${key}`);
      await bringForward(t.tabId, t.chromeId);
      await pressKey(t.chromeId, String(key));
      await settle(t.chromeId);
      return text('ok');
    },
    evaluate: async ({ tabId, expression }) => {
      const t = await target(tabId, 'running JavaScript');
      const result = await evaluate(t.chromeId, String(expression));
      return text(result === undefined ? 'undefined' : result);
    },
    // The host has already compiled a script (`build`).
    save_boost: async ({ name, code, build, timeoutMs }) => {
      const file = siteBoostName(String(name));
      if (!file) return fail('Name one site, like github.com.css or github.com.ts');
      if (file.endsWith('.ts') && !(build as CompiledBoost | undefined)?.code) return fail('The script came uncompiled; restart Flecha and try again');
      const kind = file.endsWith('.ts') ? 'script' : 'CSS';
      const site = file.replace(/\.(ts|css)$/, '');
      const old = await ctx.getBoost(file);
      const refused = await askPerson(
        {
          message: `Let an agent ${old ? 'replace' : 'add'} the Boost for ${site}?`,
          detail: `Its ${kind} (${lines(code)}) will run on every page of ${site} and its subdomains until you delete it.${old ? ` The ${kind} you have now (${lines(old.code)}) will be lost.` : ''}`,
          code: visibleCode(String(code)),
          buttons: [old ? 'Replace' : 'Add', 'Cancel'],
        },
        timeoutMs,
      );
      if (refused) return fail(refused);
      showActivity(undefined, `saving the boost ${file}`);
      const saved = await ctx.saveBoost(file, String(code), build as CompiledBoost | undefined);
      return saved ? text({ name: saved.name, kind: saved.kind }) : fail(`Couldn’t save ${file}`);
    },
    delete_boost: async ({ name, timeoutMs }) => {
      const file = siteBoostName(String(name));
      if (!file) return fail('Name one site, like github.com.css or github.com.ts');
      const old = await ctx.getBoost(file);
      if (!old) return fail(`There’s no boost named ${file}`);
      const refused = await askPerson(
        { message: `Let an agent delete ${file}?`, detail: `This Boost (${lines(old.code)}) will be gone for good.`, buttons: ['Delete', 'Cancel'] },
        timeoutMs,
      );
      if (refused) return fail(refused);
      showActivity(undefined, `deleting the boost ${file}`);
      await ctx.deleteBoost(file);
      return text({ deleted: file });
    },
    list_extensions: async () => {
      showActivity(undefined, 'listing extensions');
      const all = await chrome.management.getAll();
      return text(
        all
          .filter((e) => e.type === 'extension' && e.id !== chrome.runtime.id)
          .map((e) => ({ id: e.id, name: e.name, version: e.version, enabled: e.enabled })),
      );
    },
    install_extension: async ({ extension, timeoutMs: asked = 60000 }) => {
      // Long enough to confirm, not so long that a tab and a promise wait for ever.
      const timeoutMs = Math.min(Math.max(Number(asked) || 60000, 1000), 300000);
      const id = extensionId(String(extension));
      if (!id) return fail(`${extension} is neither an extension id nor a Web Store URL`);
      const installed = async () => (await chrome.management.get(id).catch(() => undefined)) !== undefined;
      if (await installed()) return text({ id, installed: true, note: 'Already installed' });

      const tabId = ctx.tabs.open(`https://chromewebstore.google.com/detail/${id}`, false);
      showActivity(tabId, 'installing an extension');
      const chromeId = await ctx.tabs.chromeTab(tabId);
      if (chromeId === undefined) return fail('The Web Store page couldn’t be opened');
      try {
        // The store enables its button only once the page is visible, which it isn't while
        // another window covers Flecha's.
        await debug(chromeId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
        await settle(chromeId);
        let label = '';
        for (const deadline = Date.now() + 10000; Date.now() < deadline; await wait(300)) {
          label = String((await evaluate(chromeId, FIND_WEBSTORE_BUTTON).catch(() => '')) ?? '');
          // The button is also greyed out while the store loads, so "pending" has to last.
          if (label && label !== 'pending') break;
        }
        if (label === 'installed') return text({ id, installed: true, note: 'Already installed' });
        if (!label) return fail(`The Web Store has no Add button for ${id}: it may have been taken down`);

        // "pending": an earlier install already waits for its confirmation, so there is nothing to press.
        if (label !== 'pending') {
          await bringForward(tabId, chromeId);
          const point = (await evaluate(chromeId, centerOf('[data-flecha-install]'))) as { x: number; y: number } | undefined;
          if (!point) return fail('The Add button went away before it could be pressed');
          for (const type of ['mousePressed', 'mouseReleased']) {
            await debug(chromeId, 'Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
          }
        }

        // Chromium asks the person to confirm ("Add extension?") before it installs one from
        // the Web Store; this never answers that dialog for them, it only waits.
        let asked = false;
        for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await wait(500)) {
          if (await installed()) return text({ id, installed: true });
          if (!asked && Date.now() > deadline - timeoutMs + 4000) {
            asked = true;
            showActivity(tabId, 'waiting for you to confirm the extension');
          }
        }
        return fail(`${id} isn’t installed yet: if Flecha shows “Add extension?”, confirm it there, then check with list_extensions`);
      } finally {
        if (await installed()) ctx.tabs.close(tabId);
        else await debug(chromeId, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
      }
    },
    wait_for: async ({ tabId, selector, timeoutMs = 10000 }) => {
      const t = await target(tabId, `waiting for ${selector ?? 'the page'}`);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const ready = selector
          ? await evaluate(t.chromeId, `!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false)
          : (await chrome.tabs.get(t.chromeId)).status !== 'loading';
        if (ready) return text('ready');
        await wait(200);
      }
      return fail(`Timed out after ${timeoutMs}ms`);
    },
  };

  // ---- chrome.debugger --------------------------------------------------------
  // Attached on first use and kept while the agent works, so console messages keep coming
  // (Runtime.enable replays the ones logged before); let go after two quiet minutes. Held
  // through debuggee.ts like the other features, so a responsive mirror stays a phone while
  // the agent works on it, and letting go doesn't detach a tab another feature still holds.

  const DEBUG_IDLE = 120_000;
  const HOLDER = 'agent';
  const attached = new Map<number, ReturnType<typeof setTimeout>>();
  const attaching = new Map<number, Promise<void>>();
  const consoleLogs = new Map<number, Array<{ level: string; message: string; source: string; time: number }>>();

  function keepAttached(chromeId: number) {
    clearTimeout(attached.get(chromeId));
    attached.set(
      chromeId,
      setTimeout(() => void release(chromeId, HOLDER).finally(() => forget(chromeId)), DEBUG_IDLE),
    );
  }

  function forget(chromeId: number) {
    clearTimeout(attached.get(chromeId));
    attached.delete(chromeId);
    consoleLogs.delete(chromeId);
  }

  function attach(chromeId: number): Promise<void> {
    if (attached.has(chromeId)) {
      keepAttached(chromeId);
      return Promise.resolve();
    }
    let pending = attaching.get(chromeId);
    if (!pending) {
      pending = (async () => {
        if (!(await hold(chromeId, HOLDER))) throw new Error("Flecha can't attach the debugger to this tab");
        keepAttached(chromeId);
        consoleLogs.set(chromeId, []);
        await chrome.debugger.sendCommand({ tabId: chromeId }, 'Runtime.enable');
        await chrome.debugger.sendCommand({ tabId: chromeId }, 'Log.enable');
        // The replayed messages arrive right after enabling.
        await wait(100);
      })().finally(() => attaching.delete(chromeId));
      attaching.set(chromeId, pending);
    }
    return pending;
  }

  /** Flecha's own pages can do all the person can, answering for them included. */
  async function refuseBrowserPage(chromeId: number) {
    const { url, pendingUrl } = await chrome.tabs.get(chromeId);
    if (isBrowserPage(url ?? '') || isBrowserPage(pendingUrl ?? '')) throw new Error(BROWSER_PAGE);
  }

  /** Attaches to a page that isn't the browser's own, also not by the time it is attached: that takes a moment. */
  async function attachToPage(chromeId: number) {
    await refuseBrowserPage(chromeId);
    await attach(chromeId);
    await refuseBrowserPage(chromeId);
  }

  async function debug(chromeId: number, method: string, params?: object) {
    await attachToPage(chromeId);
    return chrome.debugger.sendCommand({ tabId: chromeId }, method, params);
  }

  async function evaluate(chromeId: number, expression: string): Promise<unknown> {
    const result = (await debug(chromeId, 'Runtime.evaluate', {
      expression: `${NOT_IN_BROWSER_PAGE}\n${expression}`,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })) as { result?: { value?: unknown; unserializableValue?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'The script threw');
    }
    // NaN, Infinity, -0 and BigInts have no JSON value and come as text.
    return result.result?.unserializableValue ?? result.result?.value;
  }

  chrome.debugger.onEvent.addListener((source, method, params: any) => {
    const log = source.tabId !== undefined ? consoleLogs.get(source.tabId) : undefined;
    if (!log) return;
    if (method === 'Runtime.consoleAPICalled') {
      const level = { warning: 'warning', error: 'error', assert: 'error', debug: 'debug' }[params.type as string] ?? 'info';
      const message = (params.args ?? []).map((a: any) => (a.value !== undefined ? String(a.value) : (a.description ?? a.type))).join(' ');
      // console.error is wrapped by consoleHook.ts, whose frame comes first.
      const frame = params.stackTrace?.callFrames?.find((f: any) => !f.url.startsWith(chrome.runtime.getURL('')));
      log.push({ level, message, source: frame ? `${frame.url}:${frame.lineNumber + 1}` : '', time: params.timestamp ?? Date.now() });
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params.exceptionDetails ?? {};
      log.push({ level: 'error', message: d.exception?.description ?? d.text ?? 'Uncaught exception', source: d.url ? `${d.url}:${(d.lineNumber ?? 0) + 1}` : '', time: params.timestamp ?? Date.now() });
    } else if (method === 'Log.entryAdded') {
      const e = params.entry ?? {};
      const level = e.level === 'verbose' ? 'debug' : e.level === 'warning' || e.level === 'error' ? e.level : 'info';
      log.push({ level, message: e.text ?? '', source: e.url ? `${e.url}${e.lineNumber !== undefined ? `:${e.lineNumber + 1}` : ''}` : '', time: e.timestamp ?? Date.now() });
    } else if (method === 'Runtime.executionContextsCleared') {
      // A new page; Electron's log kept going across navigations too, so leave it.
    }
    if (log.length > 500) log.splice(0, log.length - 500);
  });
  chrome.debugger.onDetach.addListener((source) => source.tabId !== undefined && forget(source.tabId));
  chrome.tabs.onRemoved.addListener((chromeId) => forget(chromeId));

  async function pressKey(chromeId: number, key: string) {
    const { code, keyCode, text: keyText } = agentKey(key);
    const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
    await debug(chromeId, 'Input.dispatchKeyEvent', { type: keyText ? 'keyDown' : 'rawKeyDown', ...base, text: keyText, unmodifiedText: keyText });
    await debug(chromeId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  return {
    /** For connection.ts. */
    host: {
      // A host started for it gets the plan as it connects.
      send: (plan: ConnectionPlan) => (port ? post({ type: 'connection', plan }) : void connect()),
      running: () => !!port,
      call,
    },
    /** A page Flecha can't play (Widevine DRM), in Safari. */
    openInSafari: (url: string) => call('openInSafari', url),
    /** System Settings at Full Disk Access, for Safari's import. */
    openFullDiskAccess: () => call('openFullDiskAccess'),
    /** The Passwords app. */
    openApplePasswords: () => call('openApplePasswords'),
    /** Quits Flecha and opens it again; answers only if it is still here. */
    restartFlecha: () => call('restartFlecha'),
    /** What torrents.ts needs of this computer. */
    torrents: {
      read: (path: string) => call('readTorrentFile', path),
      open: (magnetOrFile: string) => call('openTorrent', magnetOrFile),
      isOpen: (app: string) => call('isAppOpen', app),
    },
    /** For UiState.agent: what a coding agent is doing, for the sidebar. */
    agentActivity(): UiState['agent'] {
      return (
        activity && {
          connected: Date.now() - activity.at < 60_000,
          busy: Date.now() - activity.at < 3_500,
          tabId: activity.tabId,
          action: activity.action,
          name: sessions.name(activity.sessionId),
          sessionId: activity.sessionId,
        }
      );
    },
    /** Each agent session, its tabs and its history. */
    sessions,
    /** What the daily backup asks of the host (lib/spacesBackup.ts). */
    backup: {
      write: (folder, json) => call('writeBackup', folder, json).catch(explain),
      chooseFolder: () => call('chooseBackupFolder').catch(explain),
      defaultFolder: () => call('defaultBackupFolder').catch(explain),
    } satisfies BackupHost,
    openPrivacySettings: () => call('openPrivacySettings'),
    /** The bridge's address while it runs, for Settings. */
    agentEndpoint: () => endpoint,
    /** Why the host last failed to start or stopped, for Settings; undefined once it works. */
    hostError: () => hostError,
    call,
    /** Keeps the host running until the function it returns is called. */
    keep,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for navigation the last action may have started, up to a few seconds. */
async function settle(chromeId: number) {
  await wait(150);
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(chromeId).catch(() => undefined);
    if (!tab || tab.status !== 'loading') return;
    await wait(100);
  }
}

function centerOf(selector: string) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return undefined;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return undefined;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`;
}

/** Scales a base64 PNG down to `width` pixels wide, as Electron's bridge did. */
async function shrink(png: string, width: number): Promise<string> {
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  if (image.width <= width) return png;
  const height = Math.round((image.height * width) / image.width);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.drawImage(image, 0, 0, width, height);
  const out = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let binary = '';
  for (let i = 0; i < out.length; i += 0x8000) binary += String.fromCharCode(...out.subarray(i, i + 0x8000));
  return btoa(binary);
}
