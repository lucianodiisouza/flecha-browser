/**
 * Automatic subtitles, made on this computer by whisper.cpp from what a page plays: live while it
 * plays, or for a whole video in one go.
 *
 * The background is in the middle: the page (subtitlesPage.ts) has the sound and shows the text,
 * the native host (native-host/subtitles.ts) has whisper.cpp. The host is started for the
 * subtitles alone, on a port of their own, so that it and the model it loads are gone as soon as
 * nobody needs them. Nothing listens to a page before the person asks, and the sidebar says so
 * while it lasts.
 */
import type { SubtitlesNote, SubtitlesView } from '../../shared/types';
import type { Store } from '../../shared/store';
import { LANGUAGES, cuesFrom, fileName, pickModel, toSrt, toVtt, type SubtitleOptions, type SubtitlePrefs, type SubtitleSize, type SubtitlesAsk, type SubtitlesProblem, type SubtitlesSay, type SubtitlesStatus, type Word } from '../../shared/subtitles';
import { HOST_NAME, type HostMethods, type ToHost, type ToShell } from '../../native-host/protocol';
import { broadcast, caller, flashIn, handle, windowOf } from '../hub';
import { OFFSCREEN_PAGE, OFFSCREEN_PORT, PAGE_PORT, type FromOffscreen, type FromPage, type MediaLook, type ToOffscreen, type ToPage, type UnreadWhy } from '../lib/subtitlesPort';
import type { MenuEntry } from '../settingsUi';
import type { MenuRun } from '../protocol';
import { otherWay } from '../connection';
import { incognito } from '../incognito';
import { openSettings } from '../settingsHandlers';

export interface SubtitlesContext {
  store: Store;
  view(): import('../../shared/types').WindowView;
  broadcastState(): void;
  liveTabId(flechaTabId: string): number | undefined;
}

type Kind = 'live' | 'file';

/** Subtitles being made, or made and still there to save. One at a time: whisper takes much of a computer. */
interface Run {
  id: number;
  kind: Kind;
  tabId: string;
  chromeId: number;
  view: SubtitlesView;
  page?: chrome.runtime.Port;
  offscreen?: chrome.runtime.Port;
  epoch: number;
  /** When the player last jumped. */
  since: number;
  /** Seconds of silence since it began; nothing once there was a sound. */
  silent?: number;
  /** Hands a whole video to FFmpeg, if it is installed and wasn't tried yet. */
  useFfmpeg?: () => void;
  withFfmpeg?: boolean;
  /** For a file on the disk, which has no page Flecha may write in: kept here instead. */
  words: Word[];
}

/** The host goes a moment after the last use, so a second request doesn't start it again. */
const HOST_REST = 15_000;
/** Silence for this long, in seconds, is worth a word. */
const SILENCE = 12;

const NOTES = {
  host: { title: 'Subtitles can’t start', text: 'Flecha’s helper isn’t registered. Quit and reopen Flecha to register it.' },
  page: { title: 'Not on this page', text: 'Flecha can’t add subtitles to its own pages, the browser’s or the Chrome Web Store’s.' },
  nothing: { title: 'Nothing to listen to', text: 'No video or sound was found on this page. Start it, then ask again.' },
  protected: { title: 'This video is protected', text: 'Its sound is encrypted (DRM), so Flecha can’t listen to it or make subtitles for it.' },
  captions: { title: 'This video has subtitles already', text: 'You can turn them on in its player. Make new ones anyway?', action: 'anyway' },
  streamed: { title: 'This video comes in pieces', text: 'Its player streams it, so subtitles can only be made while it plays. They can be saved at the end.', action: 'live' },
  tooBig: { title: 'This video is too big', text: 'Without FFmpeg, Flecha holds all of it in memory. Install FFmpeg, or use Live Subtitles.', action: 'settings' },
  tooBigToKeep: { title: 'This video is too big', text: 'It would have to be written to the disk, which this window never does. Live Subtitles work while it plays.', action: 'live' },
  tooBigAtAll: { title: 'This video is too big', text: 'Flecha reads videos of up to 4 GB. Live Subtitles work while it plays.', action: 'live' },
  blocked: { title: 'This video can’t be read', text: 'Its file is on another site, which doesn’t let this page read it. Live Subtitles work while it plays.', action: 'live' },
  noSound: { title: 'This video has no sound', text: 'There is nothing to write down.' },
  tab: { title: 'Go to the tab first', text: 'This player’s sound can only be had while its tab is on screen.' },
  notHeard: { title: 'This page can’t be listened to', text: 'Its player keeps its sound to itself.' },
  disk: { title: 'A file from your disk', text: 'Flecha can’t write over it, but it can make subtitles for all of it and save them.', action: 'file' },
  ffmpeg: { title: 'FFmpeg is needed', text: 'Flecha reads files from your disk with FFmpeg, which isn’t installed.', action: 'settings' },
  silent: { title: 'No sound so far', text: 'The page is silent, or its video is protected.' },
} satisfies Record<string, SubtitlesNote>;

const PROBLEMS: Record<SubtitlesProblem, SubtitlesNote> = {
  'no-engine': { title: 'whisper.cpp isn’t installed', text: 'Settings says how to install it.', action: 'settings' },
  'no-model': { title: 'The model is gone', text: 'Choose or download another one in Settings.', action: 'settings' },
  engine: { title: 'whisper.cpp stopped', text: 'Try again, or choose another model in Settings.', action: 'settings' },
  unreadable: { title: 'This video can’t be read', text: 'FFmpeg found no sound it knows in it. Live Subtitles work while it plays.', action: 'live' },
  'no-sound': NOTES.noSound,
  'no-room': { title: 'The disk is full', text: 'There is no room to put the video while it is read.' },
  'too-big': NOTES.tooBigAtAll,
  download: { title: 'The download failed', text: 'Try again in Settings.', action: 'settings' },
  checksum: { title: 'The download is damaged', text: 'Try again in Settings.', action: 'settings' },
};

const UNREAD: Record<UnreadWhy, SubtitlesNote> = { blocked: NOTES.blocked, streamed: NOTES.streamed, 'too-big': NOTES.tooBig, 'no-sound': NOTES.noSound };

const SIZES: SubtitleSize[] = ['small', 'medium', 'large', 'huge'];

export function registerSubtitles(ctx: SubtitlesContext) {
  const { store } = ctx;
  const prefs = (): SubtitlePrefs => store.state.subtitles ?? {};
  let run: Run | undefined;
  let nextId = 1;

  // ---- the host ------------------------------------------------------------------

  let host: chrome.runtime.Port | undefined;
  let nextCall = 1;
  const calls = new Map<number, { resolve(value: unknown): void; reject(err: Error): void }>();
  let rest: ReturnType<typeof setTimeout> | undefined;
  /** The model being downloaded, for Settings. */
  let download: Extract<SubtitlesSay, { op: 'download' }> | undefined;

  function connect() {
    if (host) return host;
    const port = chrome.runtime.connectNative(HOST_NAME);
    host = port;
    port.onMessage.addListener((message: ToShell) => {
      if (message.type === 'reply') {
        const call = calls.get(message.id);
        calls.delete(message.id);
        if (message.error) call?.reject(new Error(message.error));
        else call?.resolve(message.value);
      } else if (message.type === 'subtitles') said(message.say);
      restHost();
    });
    port.onDisconnect.addListener(() => {
      const reason = chrome.runtime.lastError?.message ?? 'The helper stopped';
      if (host === port) host = undefined;
      for (const call of calls.values()) call.reject(new Error(reason));
      calls.clear();
      if (download && !download.done) downloaded({ ...download, problem: 'download', detail: reason });
      if (run && (run.view.phase === 'live' || run.view.phase === 'making')) fail(run, PROBLEMS.engine);
    });
    return port;
  }

  function post(message: ToHost) {
    connect().postMessage(message);
    restHost();
  }

  const ask = (message: SubtitlesAsk) => {
    if (host || message.op !== 'stop') post({ type: 'subtitles', ask: message });
  };

  function call<K extends 'subtitlesStatus' | 'removeSubtitlesModel' | 'chooseSubtitlesModel'>(method: K, ...params: Parameters<HostMethods[K]>): Promise<ReturnType<HostMethods[K]>> {
    return new Promise((resolve, reject) => {
      const id = nextCall++;
      calls.set(id, { resolve: resolve as (value: unknown) => void, reject });
      post({ type: 'call', id, method, params });
    });
  }

  const working = () => !!run && ['starting', 'live', 'making'].includes(run.view.phase);

  /** Lets the host go once nothing needs it; whisper.cpp goes with it. */
  function restHost() {
    clearTimeout(rest);
    if (!host || calls.size || working() || (download && !download.done)) return;
    rest = setTimeout(() => {
      host?.disconnect();
      host = undefined;
    }, HOST_REST);
  }

  async function status(): Promise<SubtitlesStatus> {
    const found = await call('subtitlesStatus', prefs());
    const ready = !!found.engine && !!found.model;
    if (ready !== !!prefs().ready) store.setSubtitles({ ready });
    return found;
  }

  // ---- a run -----------------------------------------------------------------------

  function show(of: Run, patch: Partial<SubtitlesView>) {
    if (run !== of) return;
    of.view = { ...of.view, ...patch };
    ctx.broadcastState();
  }

  /** Stops the work and says why; words already there can still be saved. */
  function fail(of: Run, note: SubtitlesNote) {
    if (run !== of) return;
    quiet(of);
    of.page?.postMessage({ op: of.kind === 'live' ? 'end' : 'close' } satisfies ToPage);
    show(of, { phase: 'problem', note });
    restHost();
  }

  /** Nothing listens any more. */
  function quiet(of: Run) {
    ask({ op: 'stop', id: of.id });
    of.offscreen?.disconnect();
    of.offscreen = undefined;
    void chrome.offscreen?.closeDocument().catch(() => undefined);
  }

  /** Ends the run and takes its card away. `keep`: subtitles made for a whole video stay on it. */
  function close(keep = false) {
    const of = run;
    if (!of) return;
    run = undefined;
    quiet(of);
    if (!(keep && of.kind === 'file' && of.view.phase === 'done')) of.page?.postMessage({ op: 'close' } satisfies ToPage);
    ctx.broadcastState();
    restHost();
  }

  /** Stop: with something to save the card stays and offers it, else it goes. */
  function stop() {
    const of = run;
    if (!of) return;
    if (of.kind !== 'live' || of.view.phase !== 'live' || !of.view.words) return close(true);
    quiet(of);
    of.page?.postMessage({ op: 'end' } satisfies ToPage);
    show(of, { phase: 'done', note: undefined });
    restHost();
  }

  async function begin(kind: Kind, tabId: string | undefined, anyway = false) {
    const chromeId = tabId !== undefined ? ctx.liveTabId(tabId) : undefined;
    const from = windowOf(caller());
    if (tabId === undefined || chromeId === undefined) return flashIn(from, 'Open a page with a video first');
    close(true);
    const of: Run = { id: nextId++, kind, tabId, chromeId, epoch: 0, since: 0, silent: 0, words: [], view: { tabId, kind, phase: 'starting', words: 0 } };
    run = of;
    ctx.broadcastState();
    let found: SubtitlesStatus;
    try {
      found = await status();
    } catch {
      return fail(of, NOTES.host);
    }
    if (run !== of) return;
    const model = pickModel(found.models, prefs());
    if (!found.engine || !model) {
      // Settings says what is missing and how to get it.
      close();
      return void openSettings('subtitles');
    }
    const options: SubtitleOptions = { model: model.path, language: prefs().language, translate: prefs().translate };
    show(of, { translate: !!prefs().translate });
    const tab = await chrome.tabs.get(chromeId).catch(() => undefined);
    if (run !== of) return;
    if (!tab) return close();
    if (tab.url?.startsWith('file:')) return fromDisk(of, tab.url, options, found);

    const seen = await lookAt(chromeId).catch(() => undefined);
    if (run !== of) return;
    if (!seen) return fail(of, NOTES.page);
    const { frameId, media } = seen;
    if (!media && !(kind === 'live' && tab.audible)) return fail(of, NOTES.nothing);
    if (media?.protected) return fail(of, NOTES.protected);
    if (media?.captions.length && !anyway) {
      if (kind === 'file') return show(of, { phase: 'ask', note: { ...NOTES.captions, names: media.captions.filter(Boolean).slice(0, 4) } });
      flashIn(from, 'This video has subtitles of its own too');
    }
    if (kind === 'file' && media!.duration === undefined) return fail(of, NOTES.streamed);

    const page = chrome.tabs.connect(chromeId, { frameId, name: PAGE_PORT });
    of.page = page;
    page.onMessage.addListener((message: FromPage) => heardFromPage(of, message));
    page.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      of.page = undefined;
      // The page went, and the words with it.
      if (run === of) close();
    });
    const size = prefs().size ?? 'medium';
    if (kind === 'live') {
      ask({ op: 'live', id: of.id, options });
      page.postMessage({ op: 'live', size, capture: !!media } satisfies ToPage);
      if (!media) void listenToTab(of);
    } else {
      show(of, { phase: 'making', progress: 0 });
      const read = (as: 'bytes' | 'pcm') => {
        ask({ op: 'file', id: of.id, options, from: as, duration: media!.duration });
        page.postMessage({ op: 'file', size, as } satisfies ToPage);
      };
      // The browser first: it decodes what a site sends in its sandbox, which FFmpeg doesn't have.
      // It reads from the disk, where nothing of an incognito or a Tor window may be written.
      if (found.ffmpeg && !incognito) of.useFfmpeg = () => read('bytes');
      read('pcm');
    }
  }

  /** Puts the content script in the page's frames, and finds the one with the player being watched. */
  async function lookAt(tabId: number): Promise<{ frameId: number; media?: MediaLook }> {
    const target = { tabId, allFrames: true };
    await chrome.scripting.executeScript({ target, files: ['subtitlesPage.js'] });
    const looks = await chrome.scripting.executeScript({ target, func: () => globalThis.flechaSubtitles?.look() });
    const best = looks.filter((l) => l.result).sort((a, b) => b.result!.score - a.result!.score)[0];
    return { frameId: best?.frameId ?? 0, media: best?.result ?? undefined };
  }

  /** A file from the disk: extensions may not touch its page, but the host reads the file itself. */
  function fromDisk(of: Run, url: string, options: SubtitleOptions, found: SubtitlesStatus) {
    if (of.kind === 'live') return fail(of, NOTES.disk);
    if (!found.ffmpeg) return fail(of, NOTES.ffmpeg);
    let path = decodeURIComponent(new URL(url).pathname);
    if (found.platform === 'win32') path = path.slice(1).replace(/\//g, '\\');
    show(of, { phase: 'making', progress: undefined });
    ask({ op: 'file', id: of.id, options, from: 'path', path });
  }

  function heardFromPage(of: Run, message: FromPage) {
    if (message.op === 'size') return void store.setSubtitles({ size: SIZES.includes(message.size) ? message.size : 'medium' });
    if (run !== of) return;
    if (message.op === 'audio') hear(of, message.epoch, message.at, message.pcm, message.peak);
    else if (message.op === 'pause') ask({ op: 'pause', id: of.id });
    else if (message.op === 'jump') {
      of.epoch = message.epoch;
      of.since = Date.now();
      ask({ op: 'jump', id: of.id, epoch: message.epoch });
    } else if (message.op === 'unheard') {
      if (message.why === 'protected') fail(of, NOTES.protected);
      else void listenToTab(of);
    } else if (message.op === 'part') ask({ op: 'part', id: of.id, data: message.data, last: message.last });
    // Another site's file, say. Flecha could read it with its own rights, but the subtitles go on the
    // page's player, where the page's scripts would read what was said in a file they may not have.
    else if (message.op === 'unread') {
      const { useFfmpeg } = of;
      of.useFfmpeg = undefined;
      if (useFfmpeg && (message.why === 'too-big' || message.why === 'no-sound')) {
        of.withFfmpeg = true;
        useFfmpeg();
      } else fail(of, of.withFfmpeg && message.why === 'too-big' ? NOTES.tooBigAtAll : incognito && message.why === 'too-big' ? NOTES.tooBigToKeep : UNREAD[message.why]);
    } else if (message.op === 'kept') {
      // Not at every word: each state goes to every page.
      if (!!of.view.words !== !!message.words) show(of, { words: message.words });
    } else if (message.op === 'export') save(of, message.format, message.text);
    else if (message.op === 'stop') stop();
  }

  function hear(of: Run, epoch: number, at: number, pcm: string, peak: number) {
    ask({ op: 'audio', id: of.id, epoch, at, pcm });
    if (of.silent === undefined) return;
    if (peak > 0.002) {
      of.silent = undefined;
      if (of.view.note) show(of, { note: undefined });
      return;
    }
    of.silent += 0.2;
    if (of.silent < SILENCE) return;
    of.silent = 0;
    void chrome.tabs.get(of.chromeId).then((tab) => {
      if (run !== of || of.silent === undefined) return;
      // The tab is heard and its player isn't: the sound takes another way (Web Audio).
      if (tab.audible && !of.offscreen) void listenToTab(of);
      else if (!of.view.note) show(of, { note: NOTES.silent });
    });
  }

  /** What the host says. */
  function said(say: SubtitlesSay) {
    if (say.op === 'download') return downloaded(say);
    const of = run;
    if (!of || say.id !== of.id) return;
    if (say.op === 'ready') {
      of.page?.postMessage({ op: 'ready' } satisfies ToPage);
      show(of, { phase: 'live' });
    } else if (say.op === 'heard') {
      const { epoch, piece, final, at, length, words } = say;
      of.page?.postMessage({ op: 'heard', epoch, piece, final, at, length, words } satisfies ToPage);
      if (say.language !== of.view.language) show(of, { language: say.language });
    } else if (say.op === 'read') {
      // The page says how many it keeps, but 'done' may be here before that: a short video is one piece.
      if (of.page) of.page.postMessage({ op: 'read', words: say.words, language: say.language } satisfies ToPage);
      else of.words.push(...say.words);
      show(of, { progress: say.duration ? Math.min(1, say.at / say.duration) : undefined, language: say.language, words: of.page ? of.view.words || say.words.length : of.words.length });
    } else if (say.op === 'next') of.page?.postMessage({ op: 'next' });
    else if (say.op === 'done') {
      quiet(of);
      if (of.view.words) show(of, { phase: 'done', progress: 1 });
      else fail(of, { title: 'No speech was found', text: 'Nobody seems to talk in this video.' });
      restHost();
    } else if (say.op === 'problem') {
      console.warn('Flecha shell: subtitles:', say.problem, say.detail ?? '');
      fail(of, PROBLEMS[say.problem]);
    }
  }

  // ---- what the page may not do: the offscreen page -----------------------------------------

  let arrived: ((port: chrome.runtime.Port) => void) | undefined;
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === OFFSCREEN_PORT && port.sender?.id === chrome.runtime.id && !port.sender.tab) arrived?.(port);
  });

  async function offscreen(of: Run): Promise<chrome.runtime.Port | undefined> {
    await chrome.offscreen.closeDocument().catch(() => undefined);
    const port = new Promise<chrome.runtime.Port>((resolve) => (arrived = resolve));
    await chrome.offscreen.createDocument({ url: OFFSCREEN_PAGE, reasons: ['USER_MEDIA' as chrome.offscreen.Reason], justification: 'Subtitles for what a tab plays' });
    const opened = await port;
    if (run !== of) return void opened.disconnect();
    of.offscreen = opened;
    opened.onMessage.addListener((message: FromOffscreen) => {
      if (run !== of) return;
      if (message.op === 'audio') {
        // Sound from before a jump is of another passage.
        if (message.at >= of.since) hear(of, of.epoch, message.at, message.pcm, message.peak);
      } else if (message.op === 'unheard') fail(of, NOTES.notHeard);
    });
    return opened;
  }

  /**
   * The tab's sound as a whole, for a player that gives its own to nobody. Chromium lets an
   * extension hear a tab once its toolbar button was clicked there; Flecha's has no toolbar, so
   * the shell clicks its own, in answer to the person asking for subtitles on that tab.
   */
  async function listenToTab(of: Run) {
    try {
      const tab = await chrome.tabs.get(of.chromeId);
      const stream = await streamOf(tab);
      if (run !== of) return;
      if (!stream) return fail(of, tab.active ? NOTES.notHeard : NOTES.tab);
      const port = await offscreen(of);
      // The page keeps the time and shows the text.
      of.page?.postMessage({ op: 'live', size: prefs().size ?? 'medium', capture: false } satisfies ToPage);
      port?.postMessage({ op: 'listen', stream, audible: !tab.mutedInfo?.muted } satisfies ToOffscreen);
      if (of.view.phase === 'live') of.page?.postMessage({ op: 'ready' } satisfies ToPage);
    } catch (err) {
      console.warn('Flecha shell: a tab can’t be listened to:', err);
      fail(of, NOTES.notHeard);
    }
  }

  async function streamOf(tab: chrome.tabs.Tab): Promise<string | undefined> {
    const get = () => chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const now = await get().catch(() => undefined);
    if (now || !tab.active || typeof chrome.flechaPrivate?.openExtensionAction !== 'function') return now;
    // Its click opens the side panel in stock Chromium; not this time.
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    try {
      await chrome.flechaPrivate.openExtensionAction(chrome.runtime.id, { x: 0, y: 0, width: 1, height: 1 }, tab.windowId);
      for (let i = 0; i < 10; i++) {
        const stream = await get().catch(() => undefined);
        if (stream) return stream;
        await new Promise((r) => setTimeout(r, 50));
      }
    } finally {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
    return undefined;
  }

  // Heard through the offscreen page, a tab still goes silent when it's muted.
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.mutedInfo && run?.chromeId === tabId) run.offscreen?.postMessage({ op: 'audible', audible: !info.mutedInfo.muted } satisfies ToOffscreen);
  });

  // ---- saving ------------------------------------------------------------------------

  function save(of: Run, format: 'srt' | 'vtt', text: string) {
    const tab = store.state.tabs[of.tabId];
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    void chrome.downloads
      .download({
        // Under another type Chromium changes the file's extension.
        url: `data:${format === 'vtt' ? 'text/vtt' : 'application/x-subrip'};base64,${btoa(binary)}`,
        filename: fileName(tab?.customTitle || tab?.title || '', format, of.view.translate ? 'en' : of.view.language),
        conflictAction: 'uniquify',
        saveAs: false,
      })
      .then(() => flashIn(undefined, 'Subtitles saved to Downloads'));
  }

  // ---- downloading a model ----------------------------------------------------------------

  function downloaded(say: Extract<SubtitlesSay, { op: 'download' }>) {
    download = say;
    broadcast('subtitles:download', say);
    if (say.done || say.problem) {
      if (!say.problem) download = undefined;
      else download = { ...say, done: true };
      void status().catch(() => undefined);
    }
  }

  // ---- what the pages ask for ----------------------------------------------------------------

  const activeTab = () => store.activeTabOf(ctx.view())?.id;
  const given = (tabId: unknown) => (typeof tabId === 'string' && store.state.tabs[tabId] ? tabId : activeTab());

  handle({
    // Again on the same tab, it stops.
    liveSubtitles: (tabId?: string) => {
      const id = given(tabId);
      if (run && run.tabId === id && run.kind === 'live' && working()) return stop();
      return begin('live', id);
    },
    makeSubtitles: (tabId?: string) => begin('file', given(tabId)),
    stopSubtitles: () => stop(),
    /** The button of the card's note. */
    subtitlesAction: (action: string) => {
      const tabId = run?.tabId;
      const kind = run?.kind ?? 'file';
      if (action === 'settings') {
        close(true);
        return openSettings('subtitles');
      }
      if (action === 'anyway') return begin(kind, tabId, true);
      if (action === 'live' || action === 'file') return begin(action, tabId, true);
    },
    subtitlesMenu: (): MenuEntry<MenuRun>[] => [
      { label: 'Save as .srt', run: { cmd: 'saveSubtitles', args: ['srt'] } },
      { label: 'Save as .vtt', run: { cmd: 'saveSubtitles', args: ['vtt'] } },
    ],
    saveSubtitles: (as?: string) => {
      const format = as === 'vtt' ? 'vtt' : 'srt';
      if (!run?.view.words) return flashIn(windowOf(caller()), 'There are no subtitles to save');
      if (run.page) return run.page.postMessage({ op: 'export', format } satisfies ToPage);
      const cues = cuesFrom(run.words);
      save(run, format, format === 'srt' ? toSrt(cues) : toVtt(cues));
    },

    'subtitles:status': async () => ({ prefs: prefs(), status: await status(), download }),
    'subtitles:set': async (patch: SubtitlePrefs) => {
      const clean: SubtitlePrefs = {};
      if ('language' in patch) clean.language = LANGUAGES.includes(String(patch.language)) ? patch.language : undefined;
      if ('translate' in patch) clean.translate = !!patch.translate;
      if (patch.size && SIZES.includes(patch.size)) clean.size = patch.size;
      if ('model' in patch) clean.model = patch.model ? String(patch.model) : undefined;
      if ('file' in patch) clean.file = patch.file ? String(patch.file) : undefined;
      store.setSubtitles(clean);
      if (clean.size) run?.page?.postMessage({ op: 'size', size: clean.size } satisfies ToPage);
      return { prefs: prefs(), status: await status(), download };
    },
    'subtitles:download': (model: string) => {
      if (download && !download.done) return;
      // The native host fetches it, and knows nothing of the browser's proxy.
      const way = otherWay();
      if (way) return downloaded({ op: 'download', model: String(model), received: 0, size: 0, problem: 'download', detail: `It would go out directly, not through ${way}. Choose Direct in Settings › Connection first, or a model file you already have.` });
      download = { op: 'download', model: String(model), received: 0, size: 0 };
      ask({ op: 'download', model: String(model) });
    },
    'subtitles:cancel-download': () => ask({ op: 'cancelDownload' }),
    'subtitles:remove-model': (path: string) => call('removeSubtitlesModel', String(path)),
    'subtitles:choose-model': (prompt: string) => call('chooseSubtitlesModel', String(prompt)),
  });

  return { view: () => run?.view };
}
