/**
 * Faster downloads (Settings › Downloads): a big file comes in pieces through several of the
 * computer's connections at once. An extension can't choose a connection, so the native host
 * fetches them (native-host/fastDownload.ts); this decides which downloads, and stands between
 * the host and Chromium.
 *
 * Chromium begins every download as always, which gives the file its name, checks it and shows
 * it in the sidebar. Only once the host has the file coming in through two connections is
 * Chromium's own download paused, and only once the file is there is it taken off Chromium's
 * list. So it needs no click, no failed download shows up on the way, and whatever goes wrong,
 * Chromium's own simply goes on, with its cookies and all. Cancelling and starting again
 * (onDeterminingFilename) has none of that: a link that works once would be lost.
 */
import type { DownloadInfo } from '../shared/types';
import type { Store } from '../shared/store';
import { isSwitchedOn, type FastDownloadUpdate, type NetworkState } from '../shared/fastDownloads';
import type { HostMethods } from '../native-host/protocol';
import { otherWay } from './connection';
import { handle } from './hub';
import { incognito } from './incognito';
import { canSpeedUp, comesInPieces, sentAlong, unlessShared, validatorOf, type Answer } from './lib/fastDownload';
import { IS_MAC } from './lib/shortcuts';

export interface FastDownloadsContext {
  store: Store;
  call<K extends keyof HostMethods>(method: K, ...params: Parameters<HostMethods[K]>): Promise<ReturnType<HostMethods[K]>>;
}

const SESSION_KEY = 'fastDownloads';
/** How long an answer waits for its download: that long, someone may be choosing a folder. */
const ANSWER_KEPT = 60_000;

let ctx: FastDownloadsContext | undefined;
let changed = () => {};

/** What the host is fetching, by Chromium's id. `now` once two connections have it, and Chromium's is paused. */
const running = new Map<number, { now?: Extract<FastDownloadUpdate, { state: 'running' }> }>();
/** Done in this session. Chromium has forgotten these, so they are kept here. */
let finished: DownloadInfo[] = [];

const save = () => chrome.storage.session.set({ [SESSION_KEY]: { finished, paused: [...running].filter(([, d]) => d.now).map(([id]) => id) } });

const loaded = (async () => {
  if (incognito) return;
  const saved = (await chrome.storage.session.get(SESSION_KEY))[SESSION_KEY] as { finished: DownloadInfo[]; paused: number[] } | undefined;
  finished = saved?.finished ?? [];
  // The background was restarted, and the host with it: Chromium's own downloads go on.
  for (const id of saved?.paused ?? []) void chrome.downloads.resume(id).catch(() => undefined);
})();

// ---- which connections may be used -------------------------------------------------------

/**
 * Whether a download may leave another way than the pages do. Never around something that was
 * put between Flecha and the internet; the host looks for the system's own VPN and proxy
 * (native-host/connections.ts), this for what only Chromium knows and for Settings › Connection
 * (Tor, proxies, WireGuard, a Tailscale of Flecha's own). In doubt: no.
 */
async function mayUseOtherConnections(): Promise<boolean> {
  if (incognito || otherWay()) return false;
  const now = await chrome.proxy.settings.get({}).catch(() => undefined);
  // While pages go direct, a setting of Flecha's own is only about a few names (connection.ts), and leaves the rest direct.
  return now?.levelOfControl === 'controlled_by_this_extension' || now?.value?.mode === 'system' || now?.value?.mode === 'direct';
}

// ---- what Chromium asked for, and was answered -------------------------------------------

const asked = new Map<string, Pick<Answer, 'method' | 'secure' | 'sent'>>();
const answers = new Map<string, Answer>();

const onSent = (details: chrome.webRequest.OnSendHeadersDetails) => {
  // Once more after every redirect, with what goes to that address.
  const sent = sentAlong(details.requestHeaders, navigator.userAgent);
  const secure = details.url.startsWith('https:') && asked.get(details.requestId)?.secure !== false;
  asked.set(details.requestId, { method: details.method, secure, sent });
};
const onAnswered = (details: chrome.webRequest.OnResponseStartedDetails) => {
  const request = asked.get(details.requestId);
  asked.delete(details.requestId);
  if (!request) return;
  const headers = Object.fromEntries((details.responseHeaders ?? []).map((h) => [h.name.toLowerCase(), h.value ?? '']));
  const given: Answer = { ...request, url: details.url, status: details.statusCode, headers, address: details.ip };
  if (!comesInPieces(given)) return;
  const answer = unlessShared(given, answers.get(details.url));
  answers.set(details.url, answer);
  setTimeout(() => answers.get(details.url) === answer && answers.delete(details.url), ANSWER_KEPT);
};
const onOver = (details: { requestId: string }) => void asked.delete(details.requestId);

/** Only while the setting is on: no one else needs to know what was sent, cookies included. */
function listen(on: boolean) {
  const { onSendHeaders, onResponseStarted, onErrorOccurred } = chrome.webRequest;
  if (on === onSendHeaders.hasListener(onSent)) return;
  const filter: chrome.webRequest.RequestFilter = { urls: ['http://*/*', 'https://*/*'], types: ['main_frame', 'sub_frame', 'other'] as chrome.webRequest.ResourceType[] };
  if (on) {
    onSendHeaders.addListener(onSent, filter, ['requestHeaders', 'extraHeaders']);
    onResponseStarted.addListener(onAnswered, filter, ['responseHeaders']);
    onErrorOccurred.addListener(onOver, filter);
  } else {
    onSendHeaders.removeListener(onSent);
    onResponseStarted.removeListener(onAnswered);
    onErrorOccurred.removeListener(onOver);
    asked.clear();
    answers.clear();
  }
}

// ---- taking over -------------------------------------------------------------------------

/** Chromium has checked a download and given it its name. */
async function consider(id: number) {
  if (!ctx?.store.state.fastDownloads || running.has(id)) return;
  const [item] = await chrome.downloads.search({ id });
  const url = item?.finalUrl || item?.url;
  const answer = url && answers.get(url);
  if (!answer) return;
  answers.delete(url);
  if (!canSpeedUp(item, answer) || !(await mayUseOtherConnections()) || running.has(id)) return;
  running.set(id, {});
  await ctx
    .call('startFastDownload', {
      id: String(id),
      url,
      headers: answer.sent,
      address: answer.address,
      validator: validatorOf(answer.headers)!,
      total: item.totalBytes,
      path: item.filename,
      choices: ctx.store.state.downloadConnections ?? {},
    })
    .catch((err: Error) => giveUp(id, err.message));
}

/** Back to Chromium's own download. */
async function giveUp(id: number, reason: string) {
  const download = running.get(id);
  if (!running.delete(id)) return;
  console.info('Flecha shell: an ordinary download:', reason);
  if (download?.now) {
    // It may have been cut off while it waited; resuming takes it up where it was.
    await chrome.downloads.resume(id).catch((err) => console.warn('Flecha shell: a download couldn’t go on', err));
    await save();
  }
  changed();
}

/** The host says how a download goes. */
export async function fastDownloadUpdate(value: string, update: FastDownloadUpdate) {
  const id = Number(value);
  const download = running.get(id);
  if (!download || !ctx) return;
  if (update.state === 'failed') return giveUp(id, update.reason);
  if (update.state === 'running') {
    const first = !download.now;
    download.now = update;
    if (first) {
      try {
        // Refused if it is already there, or was cancelled.
        await chrome.downloads.pause(id);
      } catch {
        return stop(id);
      }
      if (!running.has(id)) return;
      void ctx.call('adoptFastDownload', value).catch(() => undefined);
      await save();
    }
    return changed();
  }
  const [item] = await chrome.downloads.search({ id });
  running.delete(id);
  if (item) finished.unshift({ id: value, filename: update.path.split('/').pop()!, path: update.path, url: item.finalUrl || item.url, received: item.totalBytes, total: item.totalBytes, state: 'completed', startedAt: Date.parse(item.startTime) });
  await save();
  changed();
  // Takes its own partial file with it.
  await chrome.downloads.cancel(id).catch(() => undefined);
  await chrome.downloads.erase({ id });
}

/** The host is gone, and what it was fetching. */
export function fastDownloadsStopped() {
  for (const id of [...running.keys()]) void giveUp(id, 'the helper stopped');
}

/** Ends the host's download, leaving Chromium's as it is. */
async function stop(id: number) {
  if (!running.delete(id)) return;
  await ctx?.call('stopFastDownload', String(id)).catch(() => undefined);
  await save();
}

function giveUpAll(reason: string) {
  for (const id of [...running.keys()]) {
    void ctx?.call('stopFastDownload', String(id)).catch(() => undefined);
    void giveUp(id, reason);
  }
}

/** False once macOS has said that the host may not use the Downloads folder. */
let folderOpen: boolean | undefined;
let askingFolder = false;
/** macOS asks about that once, in the host's name (flecha-node). In Settings, beside the switch, that makes more sense than in the middle of a download. */
function askForFolder() {
  if (askingFolder || !ctx) return;
  askingFolder = true;
  void ctx
    .call('mayUseDownloads')
    .then((may) => (folderOpen = may), () => undefined)
    .finally(() => (askingFolder = false));
}

// ---- for the sidebar's list (downloads.ts) -----------------------------------------------

/** Chromium's list, with how the host is doing and what it has finished. */
export async function withFastDownloads(list: DownloadInfo[]): Promise<DownloadInfo[]> {
  await loaded;
  const rest = list.filter((d) => !finished.some((f) => f.id === d.id));
  return [
    ...finished,
    ...rest.map((d): DownloadInfo => {
      const now = running.get(Number(d.id))?.now;
      return now ? { ...d, state: 'progressing', received: now.received, speed: now.speed, connections: now.connections } : d;
    }),
  ].sort((a, b) => b.startedAt - a.startedAt);
}

/** Opens a file the host fetched, or shows it in the Finder; false when Chromium has it. */
export function openFastDownload(id: string, reveal: boolean): boolean {
  const file = finished.find((d) => d.id === id);
  if (file) void ctx?.call('openFile', file.path, reveal).catch((err) => console.warn('Flecha shell: a file couldn’t be opened', err));
  return !!file;
}

export async function cancelFastDownload(value: string) {
  const id = Number(value);
  if (!running.has(id)) return;
  await stop(id);
  // Cut off by its server while it waited, Chromium's own can't be cancelled, only forgotten.
  const [item] = await chrome.downloads.search({ id });
  if (item?.state === 'interrupted') await chrome.downloads.erase({ id });
}

export function clearFastDownloads() {
  finished = [];
  return save();
}

/** In the first turn, for Chromium's events. `onChange` is called when the list has changed. */
export function watchDownloads(onChange: () => void) {
  changed = onChange;
  if (incognito) return;
  chrome.downloads.onChanged.addListener((delta) => {
    if (delta.filename?.current) void consider(delta.id);
    // Cancelled or resumed on Chromium's own page: that is the one that counts.
    if (running.get(delta.id)?.now && (delta.paused?.current === false || delta.error?.current === 'USER_CANCELED')) void stop(delta.id);
  });
}

/** Once the state is loaded and the host can be called. */
export function registerFastDownloads(context: FastDownloadsContext) {
  if (!IS_MAC) return;
  ctx = context;
  const { store } = context;
  let choices = JSON.stringify(store.state.downloadConnections);
  listen(!!store.state.fastDownloads);
  store.onChange(() => {
    listen(!!store.state.fastDownloads);
    if (!store.state.fastDownloads) return giveUpAll('switched off');
    if (JSON.stringify(store.state.downloadConnections) === choices) return;
    choices = JSON.stringify(store.state.downloadConnections);
    if (running.size) void context.call('chooseConnections', store.state.downloadConnections ?? {}).catch(() => undefined);
  });
  chrome.proxy.settings.onChange.addListener(() => {
    if (running.size) void mayUseOtherConnections().then((may) => may || giveUpAll('a proxy is on'));
  });
  handle({
    'settings:connections': async (): Promise<NetworkState & { on: string[]; folderClosed?: boolean }> => {
      askForFolder();
      const network = await context.call('readNetwork');
      const on = network.connections.filter((c) => isSwitchedOn(c, store.state.downloadConnections ?? {})).map((c) => c.key);
      return { ...network, on, folderClosed: folderOpen === false || undefined, inTheWay: network.inTheWay ?? ((await mayUseOtherConnections()) ? undefined : 'proxy') };
    },
  });
}
