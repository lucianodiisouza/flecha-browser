/**
 * Saving a site: the tab its pages are read in. A real tab of the browser, so a page is as the
 * person would see it, signed in and drawn by its scripts, but out of the sidebar and silent.
 *
 * The DevTools protocol holds it: a page in the background believes it is on screen (or its
 * pictures would never load), a file isn't downloaded, a dialog doesn't wait for anyone, and what
 * the page has loaded already is taken from it instead of being asked for twice.
 */
import type { CapturedPage } from '../shared/siteCopy';
import { capturePage, wakePage, type Capture } from './features/siteCopyCapture';
import { hold, onDebuggerDetach, release, send } from './features/debuggee';
import { mainPlaylists, type LoadedFile, type PageRead } from './lib/siteCopyRun';
import { sameSite } from './lib/siteCopyScope';
import { isPlatform } from './lib/siteCopyWalls';

const HOLDER = 'site-copy';
const LOAD = 30_000;
/** Bigger ones are fetched again rather than sent through the protocol in one piece. */
const LARGEST_LOADED = 16 * 1024 * 1024;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Answer {
  url: string;
  status: number;
  headers: Record<string, string>;
}

interface ResourceTree {
  frame: { id: string };
  resources: Array<{ url: string; type: string; mimeType: string; failed?: boolean; canceled?: boolean; contentSize?: number }>;
  childFrames?: ResourceTree[];
}

const gone = new Map<number, () => void>();
onDebuggerDetach((tabId) => gone.get(tabId)?.());

export class PageReader {
  private mainFrame = '';
  /** What answered for the page itself. */
  private answer?: Answer;
  private outcome?: 'file' | 'away';
  private loadedAt = 0;
  private lastTraffic = 0;
  private readonly busy = new Set<string>();
  private readonly playlists = new Map<string, { url: string; text: string }>();
  /** Where each address the page asked for led. */
  private readonly landed = new Map<string, string>();
  private readonly firstAddress = new Map<string, string>();
  private resources = new Map<string, { frameId: string; type: string }>();

  private constructor(
    private readonly tabId: number,
    private readonly start: string,
  ) {}

  /** Takes over `tabId`; `closed` is told if the tab goes away. Undefined when Chromium won't allow it. */
  static async open(tabId: number, start: string, closed: () => void): Promise<PageReader | undefined> {
    const reader = new PageReader(tabId, start);
    if (!(await hold(tabId, HOLDER))) return undefined;
    gone.set(tabId, closed);
    chrome.debugger.onEvent.addListener(reader.onEvent);
    const tree = await reader.send<{ frameTree: ResourceTree }>('Page.getFrameTree');
    reader.mainFrame = tree?.frameTree.frame.id ?? '';
    await reader.send('Page.enable');
    await reader.send('Network.enable');
    // A site's own worker would answer in its server's place, unseen by what follows.
    await reader.send('Network.setBypassServiceWorker', { bypass: true });
    // Each document waits here once its answer is known: whether it is a page, and whose.
    await reader.send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Response' }] });
    await reader.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await reader.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
    await chrome.tabs.update(tabId, { muted: true }).catch(() => undefined);
    return reader;
  }

  async close() {
    gone.delete(this.tabId);
    chrome.debugger.onEvent.removeListener(this.onEvent);
    await release(this.tabId, HOLDER);
  }

  private send<T>(method: string, params: object = {}) {
    return send<T>(this.tabId, method, params);
  }

  private onEvent = (source: chrome.debugger.Debuggee, method: string, params?: object) => {
    if (source.tabId !== this.tabId) return;
    const p = params as any;
    if (method === 'Fetch.requestPaused') void this.onDocument(p);
    else if (method === 'Page.loadEventFired') this.loadedAt = Date.now();
    else if (method === 'Page.javascriptDialogOpening') {
      // A message is read, leaving a page is fine; no question gets a yes.
      void this.send('Page.handleJavaScriptDialog', { accept: p.type === 'alert' || p.type === 'beforeunload' });
    } else if (method === 'Network.requestWillBeSent') {
      this.lastTraffic = Date.now();
      if (p.type !== 'EventSource' && p.type !== 'WebSocket') this.busy.add(p.requestId);
      if (!this.firstAddress.has(p.requestId)) this.firstAddress.set(p.requestId, p.request.url);
    } else if (method === 'Network.responseReceived') {
      const { url, mimeType } = p.response;
      this.landed.set(this.firstAddress.get(p.requestId) ?? url, url);
      if (/mpegurl|dash\+xml/i.test(mimeType) || /\.(m3u8|mpd)$/i.test(url.replace(/[?#].*/, ''))) this.playlists.set(p.requestId, { url, text: '' });
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      this.lastTraffic = Date.now();
      this.busy.delete(p.requestId);
      const list = this.playlists.get(p.requestId);
      if (list) void this.send<{ body: string }>('Network.getResponseBody', { requestId: p.requestId }).then((r) => (list.text = r?.body ?? ''));
    }
  };

  private async onDocument(p: { requestId: string; frameId: string; request: { url: string }; responseStatusCode?: number; responseHeaders?: Array<{ name: string; value: string }> }) {
    const go = () => this.send('Fetch.continueRequest', { requestId: p.requestId });
    const status = p.responseStatusCode ?? 0;
    // Frames, failures and redirects go on; what a redirect leads to stops here in its turn.
    if (p.frameId !== this.mainFrame || !status || (status >= 300 && status < 400)) return void (await go());
    const headers = Object.fromEntries((p.responseHeaders ?? []).map(({ name, value }) => [name.toLowerCase(), value]));
    if (!sameSite(p.request.url, this.start)) this.outcome = 'away';
    else if (status < 400 && (/^attachment/i.test(headers['content-disposition'] ?? '') || !/^(text\/html|application\/xhtml\+xml)/i.test(headers['content-type'] ?? 'text/html'))) this.outcome = 'file';
    if (this.outcome) return void (await this.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Aborted' }));
    this.answer = { url: p.request.url, status, headers };
    await go();
  }

  async read(address: string, signal: AbortSignal): Promise<PageRead> {
    this.forget();
    const began = Date.now();
    const visited = new Set([address]);
    try {
      const went = await this.send<{ errorText?: string }>('Page.navigate', { url: address });
      if (this.outcome) return { kind: this.outcome };
      if (!went || went.errorText) return { kind: 'failed' };
      for (const until = Date.now() + LOAD; !this.loadedAt && !this.outcome && Date.now() < until; ) {
        signal.throwIfAborted();
        await wait(100);
      }
      await this.quiet(5000, signal);
      await chrome.scripting.executeScript({ target: { tabId: this.tabId }, func: wakePage }).catch(() => undefined);
      await this.quiet(3000, signal);
      const page = (await this.capture()) ?? (await wait(1500).then(() => this.capture()));
      // The page may have gone elsewhere by itself since.
      if (this.outcome) return { kind: this.outcome };
      if (!page) return { kind: 'failed' };
      visited.add(page.captured.url);
      if (!sameSite(page.captured.url, this.start)) return { kind: 'away' };
      await this.findResources();
      const { text, password, captcha, title } = page.top;
      return { kind: 'page', page: page.captured, signs: { asked: address, landed: page.captured.url, status: this.answer?.status ?? 200, headers: this.answer?.headers ?? {}, title, text, password, captcha } };
    } finally {
      // The person didn't go there: an address with no visit but this one leaves their history.
      for (const url of visited) {
        const visits = await chrome.history.getVisits({ url }).catch(() => []);
        if (visits.length && visits.every((visit) => (visit.visitTime ?? 0) >= began)) await chrome.history.deleteUrl({ url }).catch(() => undefined);
      }
    }
  }

  private forget() {
    this.answer = this.outcome = undefined;
    this.loadedAt = 0;
    for (const map of [this.busy, this.playlists, this.landed, this.firstAddress, this.resources]) map.clear();
  }

  /** Until the page has asked for nothing new for a moment, or `most` milliseconds. */
  private async quiet(most: number, signal: AbortSignal) {
    for (const until = Date.now() + most; Date.now() < until && (this.busy.size > 2 || Date.now() - this.lastTraffic < 400); ) {
      signal.throwIfAborted();
      await wait(100);
    }
  }

  private async capture(): Promise<{ captured: CapturedPage; top: Capture } | undefined> {
    const results = await chrome.scripting.executeScript({ target: { tabId: this.tabId, allFrames: true }, func: capturePage }).catch(() => []);
    const captures = new Map(results.flatMap((r) => (r.result ? [[r.frameId, r.result] as const] : [])));
    const top = captures.get(0);
    if (!top) return undefined;
    const tree = (await chrome.webNavigation.getAllFrames({ tabId: this.tabId })) ?? [];
    const build = (frameId: number, capture: Capture, depth: number): CapturedPage => {
      const inside = tree.filter((f) => f.parentFrameId === frameId && captures.has(f.frameId));
      const frames: CapturedPage['frames'] = {};
      const place = (number: number, frame: (typeof inside)[0]) => {
        inside.splice(inside.indexOf(frame), 1);
        if (depth < 3 && !isPlatform(frame.url)) frames[number] = build(frame.frameId, captures.get(frame.frameId)!, depth + 1);
      };
      const lost = capture.frames.filter(({ number, src }) => {
        const frame = inside.find((f) => f.url === src);
        if (frame) place(number, frame);
        return !frame;
      });
      // One that went elsewhere since is still known when it is the only one left.
      if (lost.length === 1 && inside.length === 1) place(lost[0].number, inside[0]);
      const { url, base, title, html } = capture;
      // A frame written by its page has no address; it is at its page's.
      return { url: /^https?:/.test(url) ? url : top.url, base: /^https?:/.test(base) ? base : top.base, title, html, frames, streams: [] };
    };
    const captured = build(0, top, 0);
    captured.streams = mainPlaylists([...this.playlists.values()]);
    return { captured, top };
  }

  private async findResources() {
    const tree = await this.send<{ frameTree: ResourceTree }>('Page.getResourceTree');
    const add = (node: ResourceTree) => {
      for (const r of node.resources) {
        if (r.failed || r.canceled || (r.contentSize ?? 0) > LARGEST_LOADED || !/^(Image|Stylesheet|Font)$/.test(r.type)) continue;
        this.resources.set(r.url, { frameId: node.frame.id, type: r.mimeType });
      }
      node.childFrames?.forEach(add);
    };
    if (tree) add(tree.frameTree);
  }

  /** A file the open page has, as it got it. */
  async loaded(address: string): Promise<LoadedFile | undefined> {
    const resource = this.resources.get(address);
    if (!resource) return undefined;
    const got = await this.send<{ content: string; base64Encoded: boolean }>('Page.getResourceContent', { frameId: resource.frameId, url: address });
    if (!got?.content) return undefined;
    // Text comes decoded, and goes on as UTF-8 whatever it was.
    const base64 = got.base64Encoded ? got.content : btoa(Array.from(new TextEncoder().encode(got.content), (b) => String.fromCharCode(b)).join(''));
    return { base64, type: got.base64Encoded ? resource.type : `${resource.type}; charset=utf-8`, landed: this.landed.get(address) ?? address };
  }
}
