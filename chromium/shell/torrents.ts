/**
 * Torrents go to the person's own torrent app (Settings › Downloads): a magnet link clicked in a
 * page or pasted in the command bar, and a .torrent file once downloaded, each after a question
 * in the window. The downloads panel then shows those added from here (ui/torrents.ts).
 *
 * Only the regular shell does any of this; incognito windows have none. The app's password stays
 * in this file: pages are told whether there is one, never what it is.
 */
import type { Store } from '../shared/store';
import type { Debrid } from './debrid';
import { otherWay } from './connection';
import { broadcast, caller, handle, onConnect, sendToWindow, windowOf } from './hub';
import { TORRENT_APPS, TorrentError, changeTorrents, followAdded, problemText, qbittorrent, torrentAddress, transmission, type TorrentApp, type TorrentAppId, type TorrentPatch, type TorrentSource, type TorrentStatus } from './lib/torrentApps';
import { plainText, readMagnet, readTorrentFile, type Torrent } from './lib/torrents';

export interface TorrentsContext {
  store: Store;
  /** The native host's part (nativeHost.ts). */
  host: { read(path: string): Promise<string>; open(magnetOrFile: string): Promise<void>; isOpen(app: string): Promise<boolean> };
  /** The main window to ask in: this one if it is one, else the one in front. */
  window(windowId?: number): number;
  flash(windowId: number, message: string): void;
  /** The debrid service, which can fetch a magnet link too (debrid.ts). */
  debrid: Debrid;
}

/** What a window asks before anything is handed over. */
export interface TorrentQuestion {
  id: number;
  name: string;
  size?: number;
  /** The app's name; without one, whatever macOS opens torrents with. */
  app?: string;
  /** Whether there is a torrent app at all: with a debrid service there may be none. */
  on: boolean;
  /** The debrid service that could download it instead. */
  debrid?: string;
  /** The way pages take, which the app doesn't. */
  around?: string;
}

/** One row of the downloads panel. */
export type TorrentRow = TorrentStatus;

export interface TorrentSettingsView {
  app: TorrentAppId | 'system' | 'off';
  address: string;
  username: string;
  hasPassword: boolean;
  /** Why the last change wasn't taken. */
  problem?: string;
}

const SCRIPT_ID = 'flecha-magnet-links';
/** The header rule for qBittorrent, among this session's declarativeNetRequest rules. */
const RULE_ID = 7201;
/** Questions nobody answered are forgotten, oldest first. */
const MAX_QUESTIONS = 20;

// Listeners go on in the background's first turn, so the event that woke it isn't lost.
let begin!: (on: { magnet(link: string, tab?: chrome.tabs.Tab): void; downloaded(item: chrome.downloads.DownloadItem): void }) => void;
const started = new Promise<Parameters<typeof begin>[0]>((resolve) => (begin = resolve));
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.flecha === 'magnet' && typeof message.link === 'string') void started.then((on) => on.magnet(message.link, sender.tab));
});
chrome.downloads.onChanged.addListener(async ({ id, state }) => {
  if (state?.current !== 'complete') return;
  const [item] = await chrome.downloads.search({ id });
  if (item && !item.incognito && /\.torrent$/i.test(item.filename)) void started.then((on) => on.downloaded(item));
});

export function registerTorrents(ctx: TorrentsContext) {
  const { store, host, debrid } = ctx;
  const settings = () => store.state.torrents;
  const appName = () => {
    const app = settings()?.app;
    return app && app !== 'system' ? TORRENT_APPS[app].name : undefined;
  };

  // ---- the app ----------------------------------------------------------------------

  let client: { key: string; app: TorrentApp } | undefined;
  let ruled: Promise<void> = Promise.resolve();
  let ruleKey: string | undefined;

  /**
   * qBittorrent turns away a request whose Origin isn't its own address (its protection against
   * other sites' pages), and Chromium writes the extension's there; only a header rule can
   * change it. It covers this extension's own requests to that address and nothing else.
   */
  function rule() {
    const t = settings();
    const address = t?.app === 'qbittorrent' ? t.address : undefined;
    if (address === ruleKey) return ruled;
    ruleKey = address;
    const origin = address && new URL(address).origin;
    ruled = chrome.declarativeNetRequest
      .updateSessionRules({
        removeRuleIds: [RULE_ID],
        addRules: origin
          ? [
              {
                id: RULE_ID,
                condition: { urlFilter: `|${address}/api/v2/`, initiatorDomains: [chrome.runtime.id], tabIds: [chrome.tabs.TAB_ID_NONE] },
                action: {
                  type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
                  requestHeaders: ['Origin', 'Referer'].map((header) => ({ header, operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: origin })),
                },
              },
            ]
          : [],
      })
      .catch((err) => console.error('Flecha: qBittorrent’s header rule failed', err));
    return ruled;
  }

  /** Asks the app. A login it refused is remembered, and not sent again until it changes. */
  async function use<T>(ask: (app: TorrentApp) => Promise<T>): Promise<T> {
    const t = settings();
    if (!t || t.app === 'system') throw new TorrentError('failed');
    if (t.refused) throw new TorrentError('password');
    const key = JSON.stringify([t.app, t.address, t.username, t.password]);
    if (client?.key !== key) client = { key, app: (t.app === 'qbittorrent' ? qbittorrent : transmission)(t, (url, init) => fetch(url, init)) };
    await rule();
    try {
      return await ask(client.app);
    } catch (err) {
      const refused = err instanceof TorrentError && (err.problem === 'password' || err.problem === 'banned');
      const now = settings();
      if (refused && now && now.address === t.address && now.password === t.password && now.username === t.username) store.setTorrents({ ...now, refused: true });
      throw err;
    }
  }

  /** The reason in words, after looking whether the app is open when nothing answered. `inSettings`: where the login is right there. */
  async function explain(err: unknown, inSettings = false): Promise<string> {
    const t = settings();
    if (!t || t.app === 'system') return 'Choose a torrent app in Settings › Downloads first.';
    const here = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(t.address).hostname);
    const offline = err instanceof TorrentError && err.problem === 'offline';
    const open = offline && here ? await host.isOpen(t.app).catch(() => undefined) : undefined;
    const text = problemText(t.app, t.address, err, open);
    return err instanceof TorrentError && err.problem === 'password' && !inSettings ? `${text} Check them in Settings › Downloads.` : text;
  }

  // ---- asking, then adding ------------------------------------------------------------

  // Not from 1: a question from before the background restarted must not be taken for a new one.
  let nextId = Date.now();
  const questions = new Map<number, { torrent: Torrent; source: TorrentSource; path?: string }>();
  /** What the debrid service would get. */
  const magnetOf = ({ torrent, source }: { torrent: Torrent; source: TorrentSource }) => ('magnet' in source ? source.magnet : torrent.magnet);

  function ask(torrent: Torrent, source: TorrentSource, windowId?: number, path?: string) {
    const id = nextId++;
    questions.set(id, { torrent, source, path });
    if (questions.size > MAX_QUESTIONS) questions.delete(questions.keys().next().value!);
    const target = ctx.window(windowId);
    // A link clicked in a small window is asked about in the main one.
    if (target !== windowId) void chrome.windows.update(target, { focused: true }).catch(() => undefined);
    sendToWindow(target, 'torrents:ask', { id, name: torrent.name, size: torrent.size, app: appName(), on: !!settings(), debrid: magnetOf({ torrent, source }) && debrid.name(), around: otherWay() } satisfies TorrentQuestion);
  }

  function askMagnet(link: string, windowId?: number) {
    const torrent = readMagnet(link);
    if (torrent) ask(torrent, { magnet: link.trim() }, windowId);
    else ctx.flash(ctx.window(windowId), 'There’s no torrent in this link');
  }

  begin({
    magnet: (link, tab) => {
      if (settings() || debrid.name()) askMagnet(link, tab?.windowId);
      // Turned off since the page loaded: the link does what it would have without Flecha.
      else if (tab?.id !== undefined && readMagnet(link)) void chrome.tabs.update(tab.id, { url: link });
    },
    downloaded: async (item) => {
      if (!settings() && !debrid.name()) return;
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = Uint8Array.from(atob(await host.read(item.filename)), (c) => c.charCodeAt(0));
      } catch (err) {
        console.warn('Flecha: the .torrent file can’t be read', err);
        return ctx.flash(ctx.window(), 'Can’t read the .torrent file');
      }
      const torrent = await readTorrentFile(bytes);
      // A private one is for a torrent app only: without one, the file is just a file.
      if (torrent && !settings() && !torrent.magnet) return;
      if (torrent) ask(torrent, { file: bytes, name: torrent.name }, undefined, item.filename);
      else ctx.flash(ctx.window(), 'This file isn’t a torrent');
    },
  });

  function remember(torrent: Torrent, hash?: string) {
    const now = settings();
    if (!now) return;
    const hashes = [...new Set([...torrent.hashes, ...(hash && /^[0-9a-f]{40}$/.test(hash) ? [hash] : [])])];
    const others = (now.added ?? []).filter((a) => !a.hashes.some((h) => hashes.includes(h)));
    store.setTorrents({ ...now, added: [{ hashes, name: torrent.name }, ...others].slice(0, 200) });
  }

  /** Resolves with what went wrong, in words, or nothing. */
  async function add(id: number, folder?: string): Promise<string | undefined> {
    const question = questions.get(id);
    if (!question) return 'Flecha restarted meanwhile. Click the link again.';
    const { torrent, source, path } = question;
    if (settings()?.app === 'system') {
      try {
        await host.open('magnet' in source ? source.magnet : path!);
      } catch {
        return 'No app on this computer opens torrents, or Flecha’s helper isn’t running.';
      }
    } else {
      try {
        remember(torrent, await use((app) => app.add(source, folder)));
      } catch (err) {
        // One it already had is as good as added.
        const there = err instanceof TorrentError && err.problem === 'failed' && (await use((app) => app.list(torrent.hashes)).catch(() => []));
        if (!there || !there.length) return explain(err);
        remember(torrent, there[0].hash);
      }
    }
    questions.delete(id);
    // The panel opens on it now, not on the answer from just before.
    last = undefined;
    return undefined;
  }

  // ---- the downloads panel --------------------------------------------------------------

  let last: { at: number; view: Promise<{ rows: TorrentRow[]; error?: string }> } | undefined;

  /** Those added from Flecha, as the app has them now. */
  async function list(): Promise<{ rows: TorrentRow[]; error?: string }> {
    const added = settings()?.added ?? [];
    if (!added.length) return { rows: [] };
    try {
      const found = await use((app) => app.list(added.flatMap((a) => a.hashes)));
      const rows = added.flatMap((a) => {
        const status = found.find((t) => a.hashes.includes(t.hash));
        return status ? [{ ...status, name: plainText(status.name) || a.name }] : [];
      });
      const now = settings();
      // Only on an answer about all of them: one added meanwhile isn't in it.
      const next = followAdded(added, found);
      if (next !== added && now?.added === added) store.setTorrents({ ...now, added: next });
      return { rows };
    } catch (err) {
      // With nothing left to follow, a closed app isn't worth a word each time the panel opens.
      if (added.every((a) => a.done)) return { rows: [] };
      return { rows: [], error: await explain(err) };
    }
  }

  /** Every window's panel asks for itself; they share one answer. */
  function shared() {
    if (!last || Date.now() - last.at > 1500) last = { at: Date.now(), view: list() };
    return last.view;
  }

  const act = (run: (app: TorrentApp, hash: string) => Promise<void>) => async (hash: string) => {
    if (!settings()?.added?.some((a) => a.hashes.includes(String(hash)))) return undefined;
    try {
      await use((app) => run(app, String(hash)));
    } catch (err) {
      return explain(err);
    } finally {
      last = undefined;
    }
    return undefined;
  };

  // ---- Settings -------------------------------------------------------------------------

  const settingsNow = (): TorrentSettingsView => {
    const t = settings();
    return { app: t?.app ?? 'off', address: t?.address ?? '', username: t?.username ?? '', hasPassword: !!t?.password };
  };

  handle({
    'torrents:magnet': (link: string) => (settings() || debrid.name()) && askMagnet(String(link), windowOf(caller())),
    'torrents:folder': async () => {
      try {
        return { folder: plainText(await use((app) => app.folder()), 1000) };
      } catch (err) {
        return { error: await explain(err) };
      }
    },
    'torrents:add': (id: number, folder?: string) => add(Number(id), typeof folder === 'string' ? folder.trim() : undefined),
    /** Through the debrid service instead. */
    'torrents:debrid': (id: number) => {
      const question = questions.get(Number(id));
      const magnet = question && magnetOf(question);
      questions.delete(Number(id));
      if (magnet) debrid.magnet(magnet);
    },
    'torrents:cancel': (id: number) => void questions.delete(Number(id)),
    'torrents:list': () => shared(),
    'torrents:pause': act((app, hash) => app.pause(hash)),
    'torrents:resume': act((app, hash) => app.resume(hash)),
    'torrents:remove': (hash: string, deleteFiles?: boolean) => act((app, h) => app.remove(h, deleteFiles === true))(hash),
    /** The panel's Clear: finished ones leave the panel and stay in the app. */
    'torrents:clear': async () => {
      last = undefined;
      await shared();
      const now = settings();
      if (now?.added?.some((a) => a.done)) store.setTorrents({ ...now, added: now.added.filter((a) => !a.done) });
      last = undefined;
    },
    'torrents:settings': settingsNow,
    'torrents:set': (patch: TorrentPatch) => {
      const next = changeTorrents(settings(), patch && typeof patch === 'object' ? patch : {});
      if (next !== settings()) store.setTorrents(next);
      const typed = patch?.address?.trim();
      const bad = !!typed && next?.app !== undefined && next.app !== 'system' && !torrentAddress(next.app, typed);
      return { ...settingsNow(), problem: bad ? 'This isn’t an address Flecha can use. Try localhost:8080.' : undefined };
    },
    'torrents:test': async (): Promise<{ ok: boolean; text: string }> => {
      const t = settings();
      // Asked for by hand: a login refused before may be right by now.
      if (t?.refused) store.setTorrents({ ...t, refused: undefined });
      try {
        const folder = await use((app) => app.folder());
        return { ok: true, text: `Connected. ${appName()} saves to ${plainText(folder, 1000)}` };
      } catch (err) {
        return { ok: false, text: await explain(err, true) };
      }
    },
  });

  // ---- following the setting ---------------------------------------------------------------

  let scripts: Promise<void> = Promise.resolve();
  let watching: boolean | undefined;
  /** The pages' click listener is only there while an app or a debrid service is chosen. */
  function watchPages(on: boolean) {
    if (watching === on) return;
    watching = on;
    scripts = scripts
      .then(async () => {
        const there = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
        if (!on && there.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
        if (!on || there.length) return;
        await chrome.scripting.registerContentScripts([{ id: SCRIPT_ID, matches: ['http://*/*', 'https://*/*'], js: ['magnetLinks.js'], runAt: 'document_start', allFrames: true, persistAcrossSessions: true }]);
        // Pages already open don't get it by themselves.
        for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'], discarded: false })) {
          if (tab.id !== undefined) void chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['magnetLinks.js'] }).catch(() => undefined);
        }
      })
      .catch((err) => console.error('Flecha: watching magnet links failed', err));
  }

  let told: string | undefined;
  /** The pages know which app there is, for the command bar and the panel. */
  const tell = () => broadcast('torrents', { app: appName(), on: !!settings(), debrid: debrid.name() });
  function follow() {
    watchPages(!!settings() || !!debrid.name());
    void rule();
    const now = `${settings()?.app} ${debrid.name()}`;
    if (now === told) return;
    told = now;
    tell();
  }
  follow();
  store.onChange(follow);
  onConnect(tell);
}
