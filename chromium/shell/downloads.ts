/**
 * Downloads in the Chromium shell, as the Electron version did them: this
 * session's downloads for the sidebar's downloads panel, which opens when one starts.
 * Chromium does the downloading; its own download bubble is turned off, since the sidebar
 * shows them.
 *
 * "This session" is since the browser started (kept in session storage, so it survives the
 * background going to sleep). Clearing erases finished downloads from Chromium's list; the
 * files stay on disk, as in Electron.
 *
 * A big file may come through several connections at once instead (fastDownloads.ts).
 *
 * Chromium holds some files back until you say yes: what came over plain http, or is of a
 * dangerous kind. chrome.downloads can't give that yes (acceptDanger refuses the http ones), only
 * a click in chrome://downloads can, so Keep goes there and comes back once it's settled.
 *
 * TODO(chromium): Settings' download folder and "ask where to save" are Chromium prefs
 * (download.default_directory, download.prompt_for_download), which an extension can't set.
 */
import type { DownloadInfo } from '../shared/types';
import { cancelFastDownload, clearFastDownloads, openFastDownload, watchDownloads, withFastDownloads } from './fastDownloads';
import { broadcast, callAs, caller, flashIn, handle, onConnect, run, windowOf } from './hub';
import { incognito, sessionKey } from './incognito';
import { DownloadSpeeds } from './lib/downloadSpeed';
import { isFull, waitingFor } from './lib/downloadWaiting';
import { openKeepMenu } from './lib/keepMenu';
import { isShared, ownDownloads } from './lib/ownDownloads';

// Each copy of the shell (regular, incognito) keeps its own.
const SINCE_KEY = sessionKey('downloadsSince');

const since: Promise<string> = (async () => {
  const saved = (await chrome.storage.session.get(SINCE_KEY))[SINCE_KEY] as string | undefined;
  if (saved) return saved;
  const now = new Date().toISOString();
  await chrome.storage.session.set({ [SINCE_KEY]: now });
  return now;
})();

const basename = (file: string) => file.split(/[\\/]/).pop() ?? file;

/** When each download in progress was first seen with all its bytes. */
const fullSince = new Map<number, number>();

function waiting(item: chrome.downloads.DownloadItem) {
  const now = Date.now();
  if (!isFull(item)) fullSince.delete(item.id);
  else if (!fullSince.has(item.id)) fullSince.set(item.id, now);
  return waitingFor(item, now, now - (fullSince.get(item.id) ?? now));
}

function toInfo(item: chrome.downloads.DownloadItem): DownloadInfo {
  const name = basename(item.filename) || basename(new URL(item.finalUrl || item.url).pathname) || 'download';
  return {
    id: String(item.id),
    filename: name,
    path: item.filename,
    url: item.finalUrl || item.url,
    received: item.bytesReceived,
    total: Math.max(0, item.totalBytes),
    state:
      item.state === 'complete' ? 'completed' : item.state === 'in_progress' ? 'progressing' : item.error === 'USER_CANCELED' ? 'cancelled' : 'interrupted',
    waiting: waiting(item),
    startedAt: Date.parse(item.startTime),
  };
}

const speeds = new DownloadSpeeds();

/** With how fast those in progress go. */
function withSpeeds(found: chrome.downloads.DownloadItem[]): DownloadInfo[] {
  const now = Date.now();
  const list = found.map((item) => {
    const info = toInfo(item);
    return { info, moves: info.state === 'progressing' && !item.paused };
  });
  speeds.keep(new Set(list.filter(({ moves }) => moves).map(({ info }) => info.id)));
  return list.map(({ info, moves }) => (moves ? { ...info, speed: speeds.of(info.id, info.received, now) } : info));
}

/** What the panel shows beside Chromium's downloads: the sites being saved (siteCopy.ts). */
export interface DownloadSource {
  items(): DownloadInfo[];
  open(id: string): unknown;
  reveal(id: string): unknown;
  cancel(id: string): unknown;
  clear(): void;
}
let copies: DownloadSource | undefined;
export const addDownloadSource = (source: DownloadSource) => void (copies = source);
const isCopy = (id: string) => id.startsWith('copy:');
/** Shows a change in them; `started` opens the panel. */
export async function downloadsChanged(started?: DownloadInfo) {
  await emit();
  if (started) broadcast('downloads', await items(), started);
}

async function items(): Promise<DownloadInfo[]> {
  const found = ownDownloads(await chrome.downloads.search({ startedAfter: await since, limit: 0 }), incognito);
  return [...(await withFastDownloads(withSpeeds(found))), ...(copies?.items() ?? [])].sort((a, b) => b.startedAt - a.startedAt);
}

/** One of this copy's downloads by its number, and whether another one has that number too. */
async function find(id: number) {
  const all = await chrome.downloads.search({ limit: 0 });
  return { item: ownDownloads(all, incognito).find((item) => item.id === id), shared: isShared(all, id) };
}

/** Off the list; one in progress stops, and its partial file goes. */
async function remove(id: number) {
  const { item, shared } = await find(id);
  if (!item) return;
  await chrome.downloads.erase(shared ? { url: item.url, startTime: item.startTime } : { id });
}

let progressTimer: ReturnType<typeof setInterval> | undefined;

/** Sends the list; while something is downloading, again every half second for the progress bars. */
async function emit(started?: chrome.downloads.DownloadItem) {
  const list = await items();
  broadcast('downloads', list, started ? list.find((d) => d.id === String(started.id)) ?? toInfo(started) : undefined);
  // One that waits for you doesn't move: what you answer is a change of its own.
  const busy = list.some((d) => d.state === 'progressing' && !d.waiting);
  if (busy && !progressTimer) progressTimer = setInterval(() => void emit(), 500);
  if (!busy && progressTimer) {
    clearInterval(progressTimer);
    progressTimer = undefined;
  }
}

const KEEP_PAGE = 'chrome://downloads/#';
const keepTabs = async (id: number) => (await chrome.tabs.query({ url: 'chrome://downloads/*' })).filter((tab) => tab.url === KEEP_PAGE + id);

/** Chromium's list of downloads in a tab, with the file's menu open. */
async function keep(id: number) {
  const from = caller();
  if (!(await keepTabs(id)).length) callAs(from, () => run('newTab', KEEP_PAGE + id));
  for (let tries = 0; tries < 50; tries++) {
    const [tab] = await keepTabs(id);
    if (tab?.status === 'complete') {
      const { item } = await find(id);
      await chrome.tabs.update(tab.id!, { active: true });
      const shown = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: openKeepMenu, args: [basename(item?.filename ?? ''), incognito] }).catch(() => []);
      if (!shown[0]?.result) flashIn(windowOf(from), 'Keep it from its ⋮ menu');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The tab Keep opened has done its work once the file is kept or gone. */
async function closeKeepTabs(id: number) {
  const tabs = await keepTabs(id);
  if (!tabs.length || (await find(id)).item?.state === 'in_progress') return;
  for (const tab of tabs) await chrome.tabs.remove(tab.id!);
}

export function registerDownloads() {
  // The sidebar is Flecha's download UI.
  void chrome.downloads.setUiOptions({ enabled: false }).catch(() => undefined);
  chrome.downloads.onCreated.addListener((item) => item.incognito === incognito && void emit(item));
  chrome.downloads.onChanged.addListener((change) => {
    if (change.state) void closeKeepTabs(change.id);
    void emit();
  });
  chrome.downloads.onErased.addListener((erased) => {
    fullSince.delete(erased);
    void closeKeepTabs(erased);
    void emit();
  });
  watchDownloads(() => void emit());
  onConnect(() => void emit());

  const id = (value: string) => Number(value);
  handle({
    // Opening needs a click, so pages open downloads themselves (flechaApi); this is the fallback.
    openDownload: (value: string) => (isCopy(value) ? copies?.open(value) : openFastDownload(value, false) || chrome.downloads.open(id(value))),
    revealDownload: async (value: string) => {
      if (isCopy(value)) return copies?.reveal(value);
      if (openFastDownload(value, true)) return;
      const from = caller();
      if ((await find(id(value))).shared) return flashIn(windowOf(from), 'Open it from the folder you saved it in');
      await chrome.downloads.show(id(value));
    },
    cancelDownload: async (value: string) => {
      if (isCopy(value)) return copies?.cancel(value);
      await cancelFastDownload(value);
      await ((await find(id(value))).shared ? remove(id(value)) : chrome.downloads.cancel(id(value)));
    },
    keepDownload: (value: string) => keep(id(value)),
    deleteDownload: (value: string) => remove(id(value)),
    clearDownloads: async () => {
      await clearFastDownloads();
      copies?.clear();
      for (const d of await items()) if (d.state !== 'progressing' && !isCopy(d.id)) await remove(id(d.id));
      void emit();
    },
  });
}
