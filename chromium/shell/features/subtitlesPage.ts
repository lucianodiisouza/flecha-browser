/**
 * The page's side of automatic subtitles. The background puts this content script in a page's
 * frames when subtitles are asked for (subtitles.ts), never before: it finds the player, takes its
 * sound, keeps what was said with its times, and shows it (subtitlesOverlay.ts). The words are only
 * here, in the page: they go with it.
 */
import { cuesFrom, fillLines, keepWords, mediaTime, mergeShown, toSrt, toVtt, wordsWithin, type Anchor, type Cue, type Shown, type SubtitleSize, type Word } from '../../shared/subtitles';
import { PAGE_PORT, type FromPage, type MediaLook, type ToPage, type Unheard } from '../lib/subtitlesPort';
import { Overlay } from './subtitlesOverlay';
import { Unread, listenTo, readRecording } from './subtitlesSound';

declare global {
  // eslint-disable-next-line no-var
  var flechaSubtitles: { look(): MediaLook | undefined } | undefined;
}

/** The name of the track Flecha adds to a player, to tell it from the page's own. */
const TRACK = 'Flecha';
/** How long text stays once nobody speaks, in ms, and what each character adds. */
const STAYS = 2600;
const STAYS_MORE = 45;

// ---- the players in this frame --------------------------------------------------------------

/** Web components' players too: a content script may look into closed shadow roots. */
function players(root: Document | ShadowRoot = document): HTMLMediaElement[] {
  const found = [...root.querySelectorAll<HTMLMediaElement>('video, audio')];
  for (const el of root.querySelectorAll<HTMLElement>('*')) {
    if (!el.shadowRoot && !el.localName.includes('-')) continue;
    const shadow = chrome.dom.openOrClosedShadowRoot(el) as ShadowRoot | null;
    if (shadow) found.push(...players(shadow));
  }
  // One that moved to the page's own picture-in-picture window.
  const pip = (globalThis as { documentPictureInPicture?: { window?: Window } }).documentPictureInPicture?.window;
  if (root === document && pip) found.push(...players(pip.document));
  return found;
}

const hasSound = (m: HTMLMediaElement) => !m.muted && m.volume > 0;

function scoreOf(m: HTMLMediaElement) {
  if (!m.currentSrc && !m.srcObject) return 0;
  const { width, height } = m.getBoundingClientRect();
  const share = Math.min(1, (width * height) / (innerWidth * innerHeight || 1));
  // Playing counts most, then being heard; a silent loop in a corner comes last.
  return (m.paused ? 0 : 4) + (hasSound(m) ? 2 : 0) + (m.localName === 'video' ? 0.5 : 0.4) + share;
}

function bestPlayer() {
  const ranked = players().map((media) => ({ media, score: scoreOf(media) })).filter((p) => p.score > 0);
  return ranked.sort((a, b) => b.score - a.score)[0];
}

/** Subtitles the page has: tracks of the player, or a button players have for them. */
function captionsOf(media: HTMLMediaElement): string[] {
  const own = [...media.textTracks].filter((t) => (t.kind === 'subtitles' || t.kind === 'captions') && t.label !== TRACK);
  if (own.length) return own.map((t) => t.label || t.language);
  const words = /subtitle|caption|sous-titre|untertitel|subt[ií]tulo|legenda|sottotitol|ondertitel/i;
  const none = /unavailable|indisponible|nicht verfügbar|no disponible|non disponibil/i;
  let around: Element | null = media;
  for (let i = 0; i < 6 && around?.parentElement; i++) around = around.parentElement;
  const button = [...(around ?? document).querySelectorAll<HTMLElement>('button, [role="button"]')].find((b) => {
    const label = `${b.getAttribute('aria-label') ?? ''} ${b.title}`;
    return words.test(label) && !none.test(label) && b.getAttribute('aria-disabled') !== 'true' && !(b as HTMLButtonElement).disabled && b.offsetParent !== null;
  });
  return button ? [''] : [];
}

function look(): MediaLook | undefined {
  const best = bestPlayer();
  if (!best) return undefined;
  const { media, score } = best;
  return {
    score,
    kind: media.localName === 'video' ? 'video' : 'audio',
    url: media.currentSrc,
    duration: Number.isFinite(media.duration) ? media.duration : undefined,
    protected: !!media.mediaKeys,
    captions: captionsOf(media),
  };
}

// ---- one request for subtitles ------------------------------------------------------------------

class Session {
  private port: chrome.runtime.Port;
  private media = bestPlayer()?.media;
  private overlay: Overlay | undefined;
  private over = new AbortController();

  // Live
  private capture = false;
  private unlisten: (() => void) | undefined;
  private epoch = 0;
  /** When the player last landed somewhere else: sound from before that is of another passage. */
  private since = 0;
  private sinceHeard = 0;
  /** Since when the player is paused, and how long it was before that, in ms. */
  private pausedAt: number | undefined;
  private rested = 0;
  private anchors: Anchor[] = [];
  /** The pieces on screen: the ones before, settled, and the one being said. */
  private earlier: Word[] = [];
  private piece = -1;
  private length = 0;
  private shown: Shown = { words: [], settled: 0 };
  private hide: ReturnType<typeof setTimeout> | undefined;
  private stays = STAYS;

  /** What was said in each video this page played, by address and length: an ad comes and goes. */
  private kept = new Map<string, Word[]>();
  private track: TextTrack | undefined;
  private more: (() => void) | undefined;

  constructor(port: chrome.runtime.Port) {
    this.port = port;
    port.onMessage.addListener((message: ToPage) => this.take(message));
    // Subtitles made for the whole video need nobody any more; live ones do.
    port.onDisconnect.addListener(() => !this.track && this.close());
  }

  private say(message: FromPage) {
    try {
      this.port.postMessage(message);
    } catch {
      // Flecha's background is gone, and this with it.
    }
  }

  private take(message: ToPage) {
    if (message.op === 'live') this.startLive(message.size, message.capture);
    else if (message.op === 'ready') this.listening();
    else if (message.op === 'heard') this.heard(message);
    else if (message.op === 'file') this.startFile(message.size, message.as);
    else if (message.op === 'next') this.more?.();
    else if (message.op === 'read') this.read(message.words, message.language);
    else if (message.op === 'size') this.overlay?.resize(message.size);
    else if (message.op === 'export') this.export(message.format);
    else if (message.op === 'end') this.endLive();
    else if (message.op === 'close') this.close();
  }

  private open(size: SubtitleSize, live: boolean) {
    this.overlay?.remove();
    this.overlay = new Overlay(() => this.media, size, live, {
      resized: (now) => this.say({ op: 'size', size: now }),
      stop: () => {
        this.say({ op: 'stop' });
        if (!live) this.close();
      },
    });
  }

  // ---- live ----

  private startLive(size: SubtitleSize, capture: boolean) {
    this.capture = capture;
    // The background asks again without `capture` when the sound comes from the tab instead.
    if (!this.overlay) this.open(size, true);
    this.overlay!.note('Starting…');
    this.dropTrack();
    this.anchors = [];
    this.pausedAt = this.media?.paused ? Date.now() : undefined;
    this.watch();
    if (capture) this.hear();
  }

  private listening() {
    this.overlay?.note('Listening…');
    setTimeout(() => this.overlay?.note(''), 4000);
  }

  /** The player's sound, as it is before its volume, so a quiet or muted player can be read too. */
  private hear() {
    this.unlisten?.();
    this.unlisten = undefined;
    const refuse = (why: Unheard) => {
      this.capture = false;
      this.say({ op: 'unheard', why });
    };
    const media = this.media;
    if (!media) return refuse('none');
    if (media.mediaKeys) return refuse('protected');
    let stream: MediaStream;
    try {
      stream = (media as HTMLMediaElement & { captureStream(): MediaStream }).captureStream();
    } catch (err) {
      return refuse((err as DOMException).name === 'NotSupportedError' ? 'protected' : 'blocked');
    }
    // Only the sound: the picture would be copied for nothing.
    for (const picture of stream.getVideoTracks()) picture.stop();
    const [track] = stream.getAudioTracks();
    // Nothing loaded yet: 'playing' comes back here.
    if (!track) return;
    this.unlisten = listenTo(
      track,
      (pcm, at, peak) => {
        // The end of what played before a jump is still on its way during it, and a paused player may send silence.
        if (this.media?.seeking || at < this.since || at >= (this.pausedAt ?? Infinity)) return;
        this.say({ op: 'audio', epoch: this.epoch, at: this.clock(at), pcm, peak });
      },
      () => (this.unlisten = undefined),
    );
  }

  /**
   * A moment on the clock the sound is told in. It stands still while the player is paused, so a
   * sentence cut by a pause goes on after it. A tab as a whole is heard through its pauses too.
   */
  private clock(wall = Date.now()) {
    return this.capture ? Math.min(wall, this.pausedAt ?? Infinity) - this.rested : wall;
  }

  private anchor() {
    const { media } = this;
    if (!media) return;
    this.anchors.push({ wall: this.clock(), media: media.currentTime, rate: media.paused || media.seeking || media.readyState < 3 ? 0 : media.playbackRate });
    // A few minutes are plenty: text comes seconds after the sound.
    if (this.anchors.length > 900) this.anchors.splice(0, 300);
  }

  /** Follows the player, and the page to another player if it has several (a feed). */
  private watch() {
    const { signal } = this.over;
    this.anchor();
    if (this.watching) return;
    this.watching = true;
    const events = ['play', 'playing', 'pause', 'waiting', 'seeking', 'seeked', 'ratechange', 'timeupdate', 'emptied', 'ended', 'loadedmetadata'];
    // Media events don't bubble, but the document sees them on their way down.
    const roots = new Set<EventTarget>([document, ...(this.media ? [this.media, this.media.getRootNode()] : [])]);
    let last: Event | undefined;
    for (const root of roots) {
      for (const type of events) {
        root.addEventListener(
          type,
          (e) => {
            if (e !== last) this.event(type, (e.composedPath()[0] ?? e.target) as HTMLMediaElement);
            last = e;
          },
          { signal, capture: true },
        );
      }
    }
  }
  private watching = false;

  private event(type: string, target: HTMLMediaElement) {
    if (!(target instanceof HTMLMediaElement) && !('currentTime' in target)) return;
    if (target !== this.media) {
      const free = !this.media || !this.media.isConnected || this.media.paused || this.media.ended;
      if (type !== 'playing' || !free || !hasSound(target)) return;
      this.media = target;
      this.jump();
      if (this.capture) this.hear();
    }
    if (type === 'pause') this.pausedAt ??= Date.now();
    else if (type === 'play' || type === 'playing') this.goOn();
    this.anchor();
    if (type === 'pause' || type === 'ended') this.say({ op: 'pause' });
    else if (type === 'seeking' || type === 'emptied') this.jump();
    else if (type === 'seeked') this.land();
    else if (type === 'playing') {
      if (this.capture && !this.unlisten) this.hear();
      if (this.shown.words.length) this.fade();
    }
  }

  private goOn() {
    if (this.pausedAt !== undefined) this.rested += Date.now() - this.pausedAt;
    this.pausedAt = undefined;
  }

  /** Another place, or another video: nothing said before belongs on screen, nor what is still being written down. */
  private jump() {
    this.epoch++;
    this.land();
    this.say({ op: 'jump', epoch: this.epoch });
    this.clear();
  }

  private land() {
    this.since = Date.now();
    this.sinceHeard = this.clock();
  }

  private clear() {
    clearTimeout(this.hide);
    this.earlier = [];
    this.piece = -1;
    this.shown = { words: [], settled: 0 };
    this.overlay?.show([]);
  }

  private heard({ epoch, piece, final, at, length, words }: Extract<ToPage, { op: 'heard' }>) {
    if (epoch !== this.epoch) return;
    if (piece !== this.piece) {
      this.earlier = [...this.earlier, ...wordsWithin(this.shown.words, this.length)].slice(-40);
      this.shown = { words: [], settled: 0 };
      this.piece = piece;
    }
    this.length = length;
    this.shown = mergeShown(this.shown, words, length);
    if (final && words.length) {
      const place = (seconds: number) => mediaTime(this.anchors, Math.max(this.sinceHeard, at + seconds * 1000));
      const said = words.map((w) => ({ text: w.text, from: place(w.from), to: place(w.to) }));
      const kept = keepWords(this.kept.get(this.key) ?? [], said);
      this.kept.set(this.key, kept);
      this.say({ op: 'kept', words: kept.length });
    }
    if (!this.shown.words.length) return;
    const lines = fillLines([...this.earlier, ...this.shown.words]).slice(-2);
    this.overlay?.show(lines, true);
    this.stays = STAYS + lines.join('').length * STAYS_MORE;
    this.fade();
  }

  /** Takes the text away once it could be read, but not from someone who paused on it. */
  private fade() {
    clearTimeout(this.hide);
    this.hide = setTimeout(() => {
      if (!this.media?.paused || this.media.ended) this.clear();
    }, this.stays);
  }

  private get key() {
    return `${location.href.split('#')[0]} ${Math.round(this.media?.duration || 0)}`;
  }

  private endLive() {
    this.unlisten?.();
    this.unlisten = undefined;
    this.capture = false;
    this.over.abort();
    this.over = new AbortController();
    this.watching = false;
    this.clear();
    this.overlay?.remove();
    this.overlay = undefined;
  }

  // ---- a whole recording ----

  private startFile(size: SubtitleSize, as: 'bytes' | 'pcm' | undefined) {
    this.open(size, false);
    const { media } = this;
    if (!media) return this.say({ op: 'unread', why: 'blocked' });
    this.dropTrack();
    // Put on the player as any other track, and drawn here rather than by it, so it can be moved and sized.
    this.track = [...media.textTracks].find((t) => t.label === TRACK) ?? media.addTextTrack('subtitles', TRACK);
    this.track.mode = 'hidden';
    this.track.addEventListener('cuechange', () => this.drawCue(), { signal: this.over.signal });
    this.kept.set(this.key, []);
    if (!as) return;
    const send = (data: string, last: boolean) =>
      new Promise<void>((resolve) => {
        this.more = resolve;
        this.say({ op: 'part', data, last });
      });
    const { signal } = this.over;
    void readRecording(media.currentSrc, as, send, signal).catch((err) => {
      if (!signal.aborted) this.say({ op: 'unread', why: err instanceof Unread ? err.why : 'blocked' });
    });
  }

  /** Subtitles appear as they are made, so the beginning can be watched while the rest is on its way. */
  private read(words: Word[], language: string | undefined) {
    if (!this.track || !words.length) return;
    this.kept.set(this.key, [...(this.kept.get(this.key) ?? []), ...words]);
    for (const { from, to, text } of cuesFrom(words)) {
      const cue = new VTTCue(from, to, text);
      cue.id = language ?? '';
      this.track.addCue(cue);
    }
    this.say({ op: 'kept', words: this.kept.get(this.key)!.length });
    this.drawCue();
  }

  private drawCue() {
    // Turned on in the player's own menu, the player draws it.
    const cue = this.track?.mode === 'hidden' ? (this.track.activeCues?.[0] as VTTCue | undefined) : undefined;
    this.overlay?.show(cue ? cue.text.split('\n') : []);
  }

  /** A track can't be taken off a player, only emptied. */
  private dropTrack() {
    for (const track of this.media?.textTracks ?? []) {
      if (track.label !== TRACK) continue;
      for (const cue of [...(track.cues ?? [])]) track.removeCue(cue);
      track.mode = 'disabled';
    }
    this.track = undefined;
  }

  // ---- ----

  private export(format: 'srt' | 'vtt') {
    const cues: Cue[] = cuesFrom(this.kept.get(this.key) ?? []);
    this.say({ op: 'export', format, text: format === 'srt' ? toSrt(cues) : toVtt(cues) });
  }

  close() {
    this.endLive();
    this.dropTrack();
    this.kept.clear();
  }
}

if (!globalThis.flechaSubtitles) {
  globalThis.flechaSubtitles = { look };
  let session: Session | undefined;
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PAGE_PORT) return;
    session?.close();
    session = new Session(port);
  });
}
