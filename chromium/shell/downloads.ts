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
 * TODO(chromium): Settings' download folder and "ask where to save" are Chromium prefs
 * (download.default_directory, download.prompt_for_download), which an extension can't set.
 */
import type { DownloadInfo } from '../shared/types';
import { cancelFastDownload, clearFastDownloads, openFastDownload, watchDownloads, withFastDownloads } from './fastDownloads';
import { broadcast, handle, onConnect } from './hub';
import { sessionKey } from './incognito';
import { DownloadSpeeds } from './lib/downloadSpeed';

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

async function items(): Promise<DownloadInfo[]> {
  const found = await chrome.downloads.search({ startedAfter: await since, orderBy: ['-startTime'] });
  return withFastDownloads(withSpeeds(found));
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
  watchDownloads(() => void emit());
  onConnect(() => void emit());

  const id = (value: string) => Number(value);
  handle({
    // Opening needs a click, so pages open downloads themselves (flechaApi); this is the fallback.
    openDownload: (value: string) => openFastDownload(value, false) || chrome.downloads.open(id(value)),
    revealDownload: (value: string) => openFastDownload(value, true) || chrome.downloads.show(id(value)),
    cancelDownload: async (value: string) => {
      await cancelFastDownload(value);
      await chrome.downloads.cancel(id(value));
    },
    clearDownloads: async () => {
      await clearFastDownloads();
      for (const d of await items()) if (d.state !== 'progressing') await chrome.downloads.erase({ id: id(d.id) });
      void emit();
    },
  });
}
