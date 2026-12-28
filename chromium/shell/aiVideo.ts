/**
 * YouTube videos in the AI window (aiPage.ts): their captions are read from the page that's
 * open, as its own player loads them, and a long video is asked about a part at a time.
 */
import { languageName, plain, type AiMessage, type AiTask } from './lib/localAi';
import {
  PART, TRANSLATED, answerPieces, checkTimes, cleanCues, clock, joinMessages, linesFormat, makeVideo, parseCaptions, partMessages, pickTrack, readLines, secondsOf, shortenMessages,
  partSize, splitParts, translateLinesMessages, translateMessages,
  type AiVideo, type CaptionTrack,
} from './lib/aiVideo';

/** The page has a video, but nothing says what is said in it. */
export class NoCaptions extends Error {
  constructor(
    message: string,
    /** What the video's page says about it, if anything, after its title. */
    readonly description = '',
  ) {
    super(message);
  }
}

// ---- in the page --------------------------------------------------------------------------
// These run in YouTube's page, next to its player, so each holds all it needs.

interface Player extends HTMLElement {
  getPlayerResponse?(): {
    videoDetails?: { videoId?: string; title?: string; lengthSeconds?: string; shortDescription?: string; isLive?: boolean };
    captions?: {
      playerCaptionsTracklistRenderer?: {
        captionTracks?: Array<{ vssId?: string; languageCode?: string; kind?: string; baseUrl?: string }>;
        audioTracks?: Array<{ audioTrackId?: string }>;
        defaultAudioTrackIndex?: number;
      };
    };
  };
  loadModule?(name: string): void;
  unloadModule?(name: string): void;
  getOption?(module: string, name: string, options?: object): unknown;
  setOption?(module: string, name: string, value: unknown): void;
  seekTo?(seconds: number, allowSeekAhead: boolean): void;
}

function videoInPage(id: string) {
  // Going from video to video, the player can still be on the last one; from a video to a Short, the page keeps both players.
  const player = [...document.querySelectorAll<Player>('#movie_player, #shorts-player')].find((p) => p.getPlayerResponse?.()?.videoDetails?.videoId === id);
  const response = player?.getPlayerResponse?.();
  if (!response?.videoDetails) return undefined;
  const list = response.captions?.playerCaptionsTracklistRenderer;
  return {
    title: response.videoDetails.title ?? document.title,
    seconds: Number(response.videoDetails.lengthSeconds) || 0,
    description: response.videoDetails.shortDescription ?? '',
    live: response.videoDetails.isLive === true,
    ad: player!.classList.contains('ad-showing'),
    spoken: list?.audioTracks?.[list.defaultAudioTrackIndex ?? 0]?.audioTrackId?.split('.')[0],
    tracks: (list?.captionTracks ?? []).map((t) => ({ id: t.vssId ?? '', language: t.languageCode ?? '', auto: t.kind === 'asr' })),
  };
}

/**
 * Has the player load a caption track, as its CC button does, and gives the file it got. A track's
 * address alone answers nothing: YouTube only serves what its player asks for. Then the captions
 * go back to how they were, on screen and in what YouTube remembers.
 */
async function trackInPage(id: string, trackId: string) {
  const player = [...document.querySelectorAll<Player>('#movie_player, #shorts-player')].find((p) => p.getPlayerResponse?.()?.videoDetails?.videoId === id);
  if (!player?.loadModule || !player.getOption || !player.setOption) return '';
  // Looks again when something happens, not only by the clock: Chromium slows that down to
  // once a minute in a window that has been covered for a while.
  let look = () => {};
  const until = <T>(get: () => T | undefined, ms: number) =>
    new Promise<T | undefined>((resolve) => {
      const done = (got?: T) => {
        clearInterval(every);
        clearTimeout(end);
        resolve(got);
      };
      const every = setInterval(() => look(), 100);
      const end = setTimeout(done, ms);
      look = () => {
        const got = get();
        if (got) done(got);
      };
      look();
    });
  const stores = [localStorage, sessionStorage].map((store) => ({ store, was: Object.entries(store).filter(([key]) => key.startsWith('yt-player-caption')) }));
  const before = player.getOption('captions', 'track') as { vss_id?: string } | undefined;
  // Loading captions at all can bring the usual track first, so the file has to be this one's.
  const wanted = player.getPlayerResponse?.().captions?.playerCaptionsTracklistRenderer?.captionTracks?.find((t) => t.vssId === trackId)?.baseUrl;
  const same = (a: URL, b: URL) => a.pathname === b.pathname && ['v', 'lang', 'name', 'kind', 'tlang'].every((key) => (a.searchParams.get(key) ?? '') === (b.searchParams.get(key) ?? ''));
  const isTrack = (address: string) => !!wanted && same(new URL(address), new URL(wanted, location.href));
  const files: string[] = [];
  const watch = new PerformanceObserver((list) => {
    files.push(...list.getEntries().map((e) => e.name).filter(isTrack));
    look();
  });
  watch.observe({ type: 'resource' });
  const changed = () => look();
  player.addEventListener('onApiChange', changed);
  try {
    player.loadModule('captions');
    const track = await until(() => (player.getOption!('captions', 'tracklist', { includeAsr: true }) as Array<{ vss_id?: string }> | undefined)?.find((t) => t.vss_id === trackId), 4000);
    if (!track) return '';
    // A track that's on already isn't loaded again unless it goes off first.
    player.setOption('captions', 'track', {});
    player.setOption('captions', 'track', track);
    const file = await until(() => files.at(-1), 6000);
    return file ? await (await fetch(file, { cache: 'force-cache' })).text() : '';
  } finally {
    watch.disconnect();
    player.removeEventListener('onApiChange', changed);
    if (before?.vss_id) player.setOption('captions', 'track', before);
    else player.unloadModule?.('captions');
    for (const { store, was } of stores) {
      for (const key of Object.keys(store)) if (key.startsWith('yt-player-caption')) store.removeItem(key);
      for (const [key, value] of was) store.setItem(key, value);
    }
  }
}

/** The page's own transcript panel, opened for as long as it takes to read it. */
async function transcriptInPage() {
  const rows = () => [...document.querySelectorAll<HTMLElement>('transcript-segment-view-model, ytd-transcript-segment-renderer')];
  const wasOpen = rows().length > 0;
  if (!wasOpen) document.querySelector<HTMLElement>('ytd-video-description-transcript-section-renderer button')?.click();
  if (!rows().length) {
    await new Promise<void>((resolve) => {
      // They can come a few at a time: read once no more do.
      let settled: ReturnType<typeof setTimeout>;
      const watch = new MutationObserver(() => {
        if (!rows().length) return;
        clearTimeout(settled);
        settled = setTimeout(done, 300);
      });
      const done = () => {
        watch.disconnect();
        resolve();
      };
      watch.observe(document.body, { childList: true, subtree: true });
      setTimeout(done, 6000);
    });
  }
  const said = rows().map((row) => ({
    time: row.querySelector('.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp')?.textContent?.trim() ?? '',
    text: row.querySelector('.ytAttributedStringHost, .segment-text')?.textContent ?? '',
  }));
  if (!wasOpen) rows()[0]?.closest('ytd-engagement-panel-section-list-renderer')?.querySelector<HTMLElement>('#visibility-button button')?.click();
  return said;
}

/** Runs in the page: goes to that moment, if it still shows that video. */
function seekInPage(id: string, at: number) {
  const player = [...document.querySelectorAll<Player>('#movie_player, #shorts-player')].find((p) => p.getPlayerResponse?.()?.videoDetails?.videoId === id);
  if (!location.href.includes(id) || !player?.seekTo) return false;
  player.seekTo(at, true);
  return true;
}

async function inPage<Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, ...args: Args) {
  const [done] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args } as chrome.scripting.ScriptInjection<Args, Result>);
  return done?.result as Awaited<Result> | undefined;
}

// ---- reading ------------------------------------------------------------------------------

export interface ReadVideo {
  video: AiVideo;
  /** What was read, for under the title: "18:40 · captions in English, written by a person". */
  detail: string;
}

/** The captions of the video in a tab, in the answer's language or the video's own. */
export async function readVideo(tabId: number, id: string, language: string, max: number): Promise<ReadVideo> {
  let info: Awaited<ReturnType<typeof videoInPage>>;
  for (let i = 0; i < 20 && !(info = await inPage(tabId, videoInPage, id)); i++) await new Promise((r) => setTimeout(r, 250));
  if (!info) throw new NoCaptions('Flecha can’t find the video’s player on this page. Reload the page, then try again.');
  const about = info.description.trim() && `${info.title}\n\n${info.description}`;
  const track = pickTrack(info.tracks, info.spoken, language);
  if (!track) throw new NoCaptions(info.live ? 'This is live, and YouTube only has captions to read once it’s over.' : 'This video has no captions, so there’s nothing to read what is said from.', about);
  const by = (t: CaptionTrack) => (t.auto ? 'automatic' : 'written by a person');
  const named = (t: CaptionTrack) => `captions in ${languageName(t.language)}, ${by(t)}`;
  // During an ad, the player only knows the ad's own captions.
  let cues = parseCaptions((!info.ad && (await inPage(tabId, trackInPage, id, track.id).catch(() => ''))) || '');
  let used = named(track);
  if (!cues.length) {
    const said = (await inPage(tabId, transcriptInPage).catch(() => [])) ?? [];
    cues = cleanCues(said.filter((s) => /^[\d:]+$/.test(s.time)).map((s) => ({ at: secondsOf(s.time), text: s.text })));
    // The panel doesn't say which captions it shows, which is only known when they're all alike.
    if (info.tracks.length > 1) used = `the page’s transcript${info.tracks.every((t) => t.auto) ? ', automatic' : ', which can be automatic'}`;
  }
  if (!cues.length) {
    throw new NoCaptions(info.ad ? 'An ad is playing. Try again once the video has started.' : 'YouTube didn’t give this video’s captions. Start the video, then try again.', about);
  }
  return { video: makeVideo(id, info.title, cues, partSize(max)), detail: [clock(info.seconds), used].join(' · ') };
}

// ---- asking -------------------------------------------------------------------------------

export interface VideoRequest {
  video: AiVideo;
  task: AiTask;
  question: string;
  /** The answer's language, by its code. */
  language: string;
  /** What was answered and asked since the first request, for a question that follows on. */
  earlier: AiMessage[];
  /** Puts messages to the model; gives its answer as it comes, `most` tokens long at most, in the shape `format` says. */
  ask(messages: AiMessage[], most?: number, format?: object): AsyncIterable<string>;
  /** Translates one line at a time, for models that lose the times; the others get many at once, which is far fewer requests. */
  byLine: boolean;
  /** Says how far it is. */
  progress(message: string): void;
}

/** The answer about a video too long to read at once, from notes on each part. A translation comes line by line. */
export async function* askVideo({ video, task, question, language, earlier, ask, byLine, progress }: VideoRequest): AsyncGenerator<string> {
  const l = languageName(language);
  if (task === 'translate') {
    const lines = video.parts.flatMap((p) => p.split('\n'));
    if (!byLine) {
      const groups = splitParts(lines, TRANSLATED);
      for (const [i, group] of groups.entries()) {
        progress(`Translating part ${i + 1} of ${groups.length}…`);
        if (i) yield '\n';
        yield* ask(translateLinesMessages(group, l));
      }
      return;
    }
    for (const [i, line] of lines.entries()) {
      const [, time, said] = /^\[([\d:]+)\] (.*)/.exec(line)!;
      progress(`Translating ${time}, ${Math.round((i / lines.length) * 100)}% done…`);
      yield `${i ? '\n' : ''}[${time}] `;
      for await (const piece of ask(translateMessages(said, l))) yield piece.replace(/\s*\n\s*/g, ' ');
    }
    return;
  }
  const read = async (messages: AiMessage[], format?: object) => {
    let text = '';
    for await (const piece of ask(messages, 700, format)) text += piece;
    return text;
  };
  // Times that aren't in the captions go now, before an answer is built on them.
  const note = async (messages: AiMessage[]) => checkTimes(plain(await read(messages)).trim(), video.times);
  const picks = task === 'ask' || task === 'todos';
  const before = earlier.slice(-2).map((m) => m.content.slice(0, 600)).join('\n');
  let notes: string[] = [];
  for (const [i, part] of video.parts.entries()) {
    progress(`Reading part ${i + 1} of ${video.parts.length}, from ${/^\[([\d:]+)\]/.exec(part)?.[1]}…`);
    const messages = partMessages(task, video, i, l, question, before);
    notes.push(picks ? readLines(await read(messages, linesFormat(part)), part) : await note(messages));
  }
  notes = notes.filter(Boolean);
  // A very long video's notes are too long themselves.
  for (let round = 0; notes.join('\n').length > PART && round < 3; round++) {
    const groups = splitParts(notes.flatMap((n) => n.split('\n')), PART);
    notes = [];
    for (const [i, group] of groups.entries()) {
      progress(`Putting the notes together, ${i + 1} of ${groups.length}…`);
      notes.push(await note(shortenMessages(group, video, l)));
    }
  }
  progress('Writing the answer…');
  yield* ask(joinMessages(task, notes.join('\n').slice(0, PART), video, l, question, before));
}

// ---- drawing ------------------------------------------------------------------------------

/** Draws an answer whose times were checked, each a button that goes to that moment. */
export function drawAnswer(into: HTMLElement, checked: string, jump: (at: number) => void) {
  into.replaceChildren(
    ...answerPieces(checked).map((piece) => {
      if (typeof piece === 'string') return piece;
      const button = Object.assign(document.createElement('button'), { className: 'time', textContent: clock(piece), title: 'Go to this moment' });
      button.addEventListener('click', () => jump(piece));
      return button;
    }),
  );
}

/** Goes to a moment of the video in its tab, or in a new one if that tab is on something else now. */
export async function jumpTo(tabId: number, id: string, at: number) {
  const there = await inPage(tabId, seekInPage, id, at).catch(() => false);
  if (there) await chrome.tabs.update(tabId, { active: true });
  else await chrome.tabs.create({ url: `https://www.youtube.com/watch?v=${id}&t=${at}s` });
}
