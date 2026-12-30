/**
 * Save This Page and Save This Site: a copy of a website in Downloads that opens offline. The
 * pages come from a tab of the browser (siteCopyReader.ts), the files through its fetch, and the
 * native host writes them (native-host/siteCopy.ts), since an extension can only write to Downloads
 * one download at a time, each with its own row. What to follow and how fast is in
 * lib/siteCopyRun.ts. The downloads panel shows a copy as it shows a download.
 */
import type { DownloadInfo } from '../shared/types';
import type { CopyScope } from '../shared/siteCopy';
import { addressFor } from './connection';
import { addDownloadSource, downloadsChanged } from './downloads';
import { caller, flashIn, handle, windowOf } from './hub';
import { incognito } from './incognito';
import { linksOf } from './features/siteCopyCapture';
import { Frontier, sectionOf } from './lib/siteCopyScope';
import { diskReason, runCopy, type CopyOptions, type CopyTools } from './lib/siteCopyRun';
import type { registerNativeHost } from './nativeHost';
import { PageReader } from './siteCopyReader';
import { isKept } from './tailscale';

export interface SiteCopyContext {
  host(): ReturnType<typeof registerNativeHost> | undefined;
  /** The page in front in the window that asks. */
  page(): { chromeId: number; url: string; title: string } | undefined;
  /** A tab for the copy, in the same cookie jar as `beside` and out of the sidebar. */
  openTab(beside: number): Promise<{ id: number; separate: boolean }>;
  closeTab(id: number): void;
}

/** What the window about a copy shows before it starts. */
export interface SiteLook {
  url: string;
  title: string;
  section: string;
  /** Pages the page in front links to, itself included, for each way to go. */
  found: Record<Exclude<CopyScope, 'page'>, number>;
}

const PAGES = { least: 1, most: 5000 };
const NOT_HERE = 'Not available in incognito';
const STOPPED = 'you stopped it';
const NO_WAY = 'The connection isn’t ready, so nothing can be saved yet';
/** Whether an address can open now, by the way pages take (connection.ts). */
const opens = (address: string) => addressFor(address) === address;

/**
 * Every file a copy asks for itself goes through here, and through the browser: its proxy or Tor,
 * its ad blocker and its cookies apply, and the native host never touches the network. Anything
 * that must be checked before a copy may go on the web (a connection that isn't ready, say)
 * belongs here, and has to throw.
 */
function fetchFile(address: string, init: RequestInit): Promise<Response> {
  if (incognito) throw new Error(NOT_HERE);
  if (!opens(address)) throw new Error(NO_WAY);
  return fetch(address, { ...init, referrerPolicy: 'no-referrer' });
}

export function registerSiteCopy(ctx: SiteCopyContext) {
  const items: Array<DownloadInfo & { stop?: AbortController }> = [];
  const shown = () => items.map(({ stop, ...item }) => item);

  async function save(options: CopyOptions, from: { chromeId: number }, windowId: number | undefined) {
    const host = ctx.host();
    if (!host) return flashIn(windowId, NOT_HERE);
    const running = items.findIndex((item) => item.stop);
    if (running >= 0) {
      flashIn(windowId, 'Another site is being saved');
      return void downloadsChanged(shown()[running]);
    }
    const stop = new AbortController();
    const name = new URL(options.url).host.replace(/^www\./, '');
    const item: (typeof items)[0] = {
      id: `copy:${Date.now()}`, filename: name, path: '', url: options.url, received: 0, total: 1, state: 'progressing', startedAt: Date.now(), stop,
      copy: { pages: 0, expected: 1, bytes: 0, leftOut: 0 },
    };
    items.unshift(item);
    void downloadsChanged(shown()[0]);
    const letGo = host.keep();
    let tab: { id: number; separate: boolean } | undefined;
    let reader: PageReader | undefined;
    try {
      tab = await ctx.openTab(from.chromeId);
      reader = await PageReader.open(tab.id, options.url, () => stop.abort('its window was closed'));
      if (!reader) throw new Error('This page can’t be saved');
      const { separate } = tab;
      const read = reader;
      const call = (method: Parameters<typeof host.call>[0]) => (...params: any[]) => (host.call as (m: string, ...p: unknown[]) => Promise<any>)(method, ...params);
      const result = await runCopy(
        options,
        {
          host: {
            copyStart: async (start) => {
              const made = await host.call('copyStart', start);
              item.path = made.path;
              item.filename = made.path.split(/[\\/]/).pop()!;
              return made;
            },
            copyPage: call('copyPage'), copyAlias: call('copyAlias'), copyFileStart: call('copyFileStart'), copyFileChunk: call('copyFileChunk'), copyFileEnd: call('copyFileEnd'),
            copyJoin: call('copyJoin'), copyWritePage: call('copyWritePage'), copyFinish: call('copyFinish'), copyShow: call('copyShow'),
          } satisfies CopyTools['host'],
          open: (address, signal) => read.read(address, signal),
          loaded: (address) => read.loaded(address),
          // A Space with its own logins keeps them in the tab: fetch has the other Spaces' cookies, so it goes without.
          fetch: (address, init) => fetchFile(address, separate ? { ...init, credentials: 'omit' } : init),
          // The panel reads the list twice a second while something is under way.
          changed: ({ pages, expected, bytes }) => {
            Object.assign(item, { received: pages, total: expected });
            Object.assign(item.copy!, { pages, expected, bytes });
          },
        },
        stop.signal,
      );
      item.state = result.pages ? 'completed' : stop.signal.aborted ? 'cancelled' : 'interrupted';
      item.copy = { pages: result.pages, expected: result.pages, bytes: result.bytes, leftOut: result.leftOut.size, stopped: result.stopped };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      item.state = 'interrupted';
      item.copy!.stopped = /^No method/.test(message) ? 'Flecha’s helper is older than this version: quit and reopen Flecha' : diskReason(message);
    } finally {
      item.stop = undefined;
      letGo();
      await reader?.close();
      if (tab) ctx.closeTab(tab.id);
      const { pages, stopped } = item.copy!;
      // The sidebar has room for a few words; the panel comes back to say why.
      if (!stopped) flashIn(windowId, 'Saved in Downloads');
      else if (stopped !== STOPPED) flashIn(windowId, pages ? 'Not all of it was saved' : 'It couldn’t be saved');
      void downloadsChanged(stopped && stopped !== STOPPED ? shown()[items.indexOf(item)] : undefined);
    }
  }

  const find = (id: string) => items.find((item) => item.id === id);
  const show = (id: string, open: boolean) => {
    const item = find(id);
    if (item?.path) return ctx.host()?.call('copyShow', item.path, open);
  };
  addDownloadSource({
    items: shown,
    open: (id) => (find(id)?.state === 'completed' ? show(id, true) : undefined),
    reveal: (id) => show(id, false),
    cancel: (id) => find(id)?.stop?.abort(STOPPED),
    clear: () => {
      for (const item of [...items]) if (!item.stop) items.splice(items.indexOf(item), 1);
    },
  });

  const ready = (windowId: number | undefined) => {
    const page = ctx.page();
    if (incognito) return void flashIn(windowId, NOT_HERE);
    if (!page || !/^https?:/.test(page.url)) return void flashIn(windowId, 'Open a web page to save it');
    // Its files would be asked for in no tab's name, which gets nothing there (tailscale.ts).
    if (isKept(page.url)) return void flashIn(windowId, 'Sites of your private network can’t be saved');
    // Flecha's own page waits in its place.
    if (!opens(page.url)) return void flashIn(windowId, NO_WAY);
    return page;
  };

  handle({
    /** What the window needs to know before it asks how far to go. */
    'siteCopy:look': async (): Promise<SiteLook | undefined> => {
      const page = ready(windowOf(caller()));
      if (!page) return undefined;
      const [links] = await chrome.scripting.executeScript({ target: { tabId: page.chromeId }, func: linksOf }).catch(() => []);
      const count = (scope: CopyScope) => {
        const frontier = new Frontier(page.url, scope, PAGES.most, { allows: () => true, delay: 0 });
        frontier.add(links?.result ?? [], 0);
        return frontier.waiting;
      };
      return { url: page.url, title: page.title, section: sectionOf(page.url), found: { links: count('links'), section: count('section'), site: count('site') } };
    },
    saveSite: (asked: Partial<CopyOptions> & { scope: CopyScope }) => {
      const windowId = windowOf(caller());
      const page = ready(windowId);
      if (!page) return;
      const options: CopyOptions = {
        url: page.url.replace(/#.*/s, ''),
        scope: (['links', 'section', 'site'] as const).find((s) => s === asked.scope) ?? 'page',
        maxPages: asked.scope === 'page' ? 1 : Math.min(PAGES.most, Math.max(PAGES.least, Math.round(Number(asked.maxPages) || 100))),
        big: asked.big !== false,
        // One page is saved without a question first, so it may take less.
        maxTotalMB: (asked.scope === 'page' ? 2 : 10) * 1024,
        maxFileMB: Math.min(10_000, Math.max(10, Number(asked.maxFileMB) || 500)),
      };
      void save(options, page, windowId);
    },
  });
}
