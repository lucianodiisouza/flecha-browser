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
 * TODO(chromium): Settings' download folder and "ask where to save" are Chromium prefs
 * (download.default_directory, download.prompt_for_download), which an extension can't set.
 */
import type { DownloadInfo } from '../shared/types';
import { broadcast, handle, onConnect } from './hub';
import { sessionKey } from './incognito';

// Each copy of the shell (regular, incognito) keeps its own.
const SINCE_KEY = sessionKey('downloadsSince');

const since: Promise<string> = (async () => {
  const saved = (await chrome.storage.session.get(SINCE_KEY))[SINCE_KEY] as string | undefined;
  if (saved) return saved;
  const now = new Date().toISOString();
  await chrome.storage.session.set({ [SINCE_KEY]: now });
  return now;
})();

const basename = (file: string) => file.split('/').pop() ?? file;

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
    startedAt: Date.parse(item.startTime),
  };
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
  const found = await chrome.downloads.search({ startedAfter: await since, orderBy: ['-startTime'] });
  return [...found.map(toInfo), ...(copies?.items() ?? [])].sort((a, b) => b.startedAt - a.startedAt);
}

let progressTimer: ReturnType<typeof setInterval> | undefined;

/** Sends the list; while something is downloading, again every half second for the progress bars. */
async function emit(started?: chrome.downloads.DownloadItem) {
  const list = await items();
  broadcast('downloads', list, started ? list.find((d) => d.id === String(started.id)) ?? toInfo(started) : undefined);
  const busy = list.some((d) => d.state === 'progressing');
  if (busy && !progressTimer) progressTimer = setInterval(() => void emit(), 500);
  if (!busy && progressTimer) {
    clearInterval(progressTimer);
    progressTimer = undefined;
  }
}

export function registerDownloads() {
  // The sidebar is Flecha's download UI.
  void chrome.downloads.setUiOptions({ enabled: false }).catch(() => undefined);
  chrome.downloads.onCreated.addListener((item) => void emit(item));
  chrome.downloads.onChanged.addListener(() => void emit());
  chrome.downloads.onErased.addListener(() => void emit());
  onConnect(() => void emit());

  const id = (value: string) => Number(value);
  handle({
    // Opening needs a click, so pages open downloads themselves (flechaApi); this is the fallback.
    openDownload: (value: string) => (isCopy(value) ? copies?.open(value) : chrome.downloads.open(id(value))),
    revealDownload: (value: string) => (isCopy(value) ? copies?.reveal(value) : chrome.downloads.show(id(value))),
    cancelDownload: (value: string) => (isCopy(value) ? copies?.cancel(value) : chrome.downloads.cancel(id(value))),
    clearDownloads: async () => {
      copies?.clear();
      for (const d of await items()) if (d.state !== 'progressing' && !isCopy(d.id)) await chrome.downloads.erase({ id: id(d.id) });
      void emit();
    },
  });
}
