/**
 * The Watch page's player: Chromium's own <video> (MP4, WebM, MKV and HLS), with media-chrome's
 * controls in Flecha's icons and colours. It says so when a file can't be played, or only in part.
 */
import 'media-chrome/media-controller';
import 'media-chrome/media-control-bar';
import 'media-chrome/media-play-button';
import 'media-chrome/media-seek-backward-button';
import 'media-chrome/media-seek-forward-button';
import 'media-chrome/media-mute-button';
import 'media-chrome/media-volume-range';
import 'media-chrome/media-time-display';
import 'media-chrome/media-time-range';
import 'media-chrome/media-pip-button';
import 'media-chrome/media-fullscreen-button';
import 'media-chrome/media-loading-indicator';
// The menus make their items without bringing the element along.
import 'media-chrome/menu/media-chrome-menu-item';
import 'media-chrome/menu/media-captions-menu';
import 'media-chrome/menu/media-captions-menu-button';
import 'media-chrome/menu/media-playback-rate-menu';
import 'media-chrome/menu/media-playback-rate-menu-button';
import type MediaController from 'media-chrome/media-controller';
import type { Subtitle } from './lib/addonProtocol';
import { clock, fileType, troubleOf } from './lib/playback';
import { decodeSubtitles, languageName, languageTag, parseSubtitleFile } from './lib/subtitles';
import { invoke } from './client';
import { fetchSubtitles } from './watchData';
import { h, icon } from './watchDom';
import { toast } from './settingsUi';

export interface Playing {
  heading: string;
  /** Under it: the episode. */
  detail: string;
  url: string;
  filename?: string;
  /** Seconds in. */
  start: number;
  live: boolean;
  subtitles: Subtitle[];
  /** More of them, from other add-ons, as they answer. */
  moreSubtitles: Array<Promise<Subtitle[]>>;
  /** The episode after this one. */
  next?: { label: string; play(): void };
  /** Back to the title. */
  close(): void;
  /** Where it is, now and then, and when it stops. */
  position(time: number, duration: number): void;
}

/** The language subtitles were last shown in; empty when they were turned off. Forgotten with an incognito window. */
const SUBTITLES_KEY = 'watch:subtitles';
const SAVE_EVERY_MS = 5000;
const NEXT_SECONDS = 8;

const root = document.getElementById('player')!;
let stop: (() => void) | undefined;

export const playing = () => !!stop;
export function closePlayer() {
  if (!stop) return;
  stop();
  // The next episode keeps them; leaving the player doesn't.
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => undefined);
}

const button = (label: string, run: () => void, props = {}) => h('button', { class: 'button', type: 'button', onClick: run, ...props }, label);

/** Opens a video in the computer's own player, or copies its address where that can't be done. */
export async function openInPlayer(url: string, type: string | undefined) {
  try {
    // A playlist's own app is for music.
    const app = await invoke<string | undefined>('watch:open-in-player', url, type && type !== 'm3u8' ? type : 'mp4');
    if (!app) throw new Error('No answer');
    toast(`Opened in ${app}`);
  } catch {
    await navigator.clipboard.writeText(url);
    toast('Address copied: paste it into your video player');
  }
}

export function play(what: Playing) {
  stop?.();
  const ended = new AbortController();
  const { signal } = ended;
  const type = fileType(what.url, what.filename);
  const ways = () => [
    button('Open in Default Player', () => void openInPlayer(what.url, type)),
    button('Copy Address', () => void navigator.clipboard.writeText(what.url).then(() => toast('Address copied'))),
  ];

  const video = h('video', { slot: 'media', playsinline: true, autoplay: true, preload: 'auto' });
  const back = h('button', { class: 'round', type: 'button', 'aria-label': 'Back', onClick: what.close }, icon('arrowLeft'));
  const heading = h('div', { class: 'player-title' }, h('strong', {}, what.heading), what.detail && h('span', {}, what.detail));
  const next = what.next && h('button', { class: 'player-next', type: 'button', title: what.next.label, onClick: what.next.play }, icon('next'), h('span', {}, 'Next Episode'));
  const captions = h('media-captions-menu-button', {}, icon('captions', 'icon'));
  const controller = h(
    'media-controller',
    { lang: document.documentElement.lang || 'en', autohide: '3', keyboardupvolumestep: '0.05', keyboarddownvolumestep: '0.05', defaultstreamtype: what.live ? 'live' : 'on-demand' },
    video,
    h('div', { slot: 'top-chrome', class: 'player-top' }, back, heading),
    h('media-loading-indicator', { slot: 'centered-chrome', noautohide: true }),
    h('media-captions-menu', { hidden: true, anchor: 'auto' }),
    h('media-playback-rate-menu', { hidden: true, anchor: 'auto', rates: '0.5 0.75 1 1.25 1.5 2' }),
    h(
      'div',
      { class: 'player-bottom' },
      !what.live && h('media-time-range'),
      h(
        'media-control-bar',
        {},
        h('media-play-button', {}, icon('play', 'play'), icon('pause', 'pause')),
        !what.live && h('media-seek-backward-button', { seekoffset: '10' }, icon('back10', 'icon')),
        !what.live && h('media-seek-forward-button', { seekoffset: '10' }, icon('forward10', 'icon')),
        h('media-mute-button', {}, icon('muted', 'off'), icon('volume', 'low'), icon('volume', 'medium'), icon('volume', 'high')),
        h('media-volume-range'),
        what.live ? h('span', { class: 'player-live' }, 'Live') : h('media-time-display', { showduration: true }),
        h('span', { class: 'spacer' }),
        next,
        captions,
        !what.live && h('media-playback-rate-menu-button'),
        h('media-pip-button', {}, icon('pip', 'icon')),
        h('media-fullscreen-button', {}, icon('expand', 'enter'), icon('shrink', 'exit')),
      ),
    ),
  ) as MediaController;
  controller.fullscreenElement = root;
  root.replaceChildren(controller);
  root.hidden = false;

  // ---- notes and questions over the picture ----
  let note: HTMLElement | undefined;
  const say = (title: string, detail: string, actions: HTMLElement[], big = false) => {
    note?.remove();
    note = h('div', { class: big ? 'player-note big' : 'player-note', role: big ? 'alertdialog' : 'status', 'aria-label': title }, h('strong', {}, title), h('p', {}, detail), h('div', { class: 'actions' }, ...actions));
    root.append(note);
    if (big) actions[0].focus();
  };
  const dismiss = () => button('Close', () => note?.remove());

  const position = () => !what.live && !signal.aborted && what.position(video.currentTime, video.duration);

  async function failed(error: MediaError) {
    const at = video.currentTime;
    // Only the server's first byte: is the file there at all?
    const status = await fetch(what.url, { headers: { range: 'bytes=0-0' }, credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
      .then((r) => (void r.body?.cancel(), r.status))
      .catch(() => undefined);
    if (signal.aborted) return;
    controller.toggleAttribute('data-failed', true);
    const others = button('Other Streams', what.close, { class: 'button primary' });
    const trouble = troubleOf(error, type, status);
    if (trouble === 'gone') return say('This file isn’t there', `Its server answered ${status}.`, [others], true);
    if (trouble === 'network') return say('This stream doesn’t answer', 'Its server can’t be reached, or stopped sending. It may work again later.', [button('Try Again', () => play({ ...what, start: at || what.start }), { class: 'button primary' }), others], true);
    if (trouble === 'damaged') return say('This file can’t be read any further', `It stopped at ${clock(at)}. It may be damaged, or change to a format Flecha can’t play.`, [others, ...ways()], true);
    say(type ? `Flecha can’t play this ${type.toUpperCase()} file` : 'Flecha can’t play this file', 'Its format isn’t one a browser reads. Your computer’s own video player may.', [others, ...ways()], true);
  }

  // ---- subtitles: listed at once, read when chosen ----
  const tracks = new Map<TextTrack, Subtitle>();
  const loaded = new Set<TextTrack>();
  const labels = new Set<string>();
  let shown: TextTrack | undefined;
  function addSubtitles(list: Subtitle[]) {
    for (const subtitle of list) {
      if ([...tracks.values()].some((s) => s.url === subtitle.url)) continue;
      const name = subtitle.label ?? (languageName(subtitle.lang, controller.lang || 'en') || 'Subtitles');
      // The menu tells them apart by their names.
      let label = name;
      for (let n = 2; labels.has(label); n++) label = `${name} ${n}`;
      labels.add(label);
      const track = video.addTextTrack('subtitles', label, languageTag(subtitle.lang) ?? '');
      track.mode = 'disabled';
      tracks.set(track, subtitle);
    }
    const wanted = localStorage.getItem(SUBTITLES_KEY);
    if (!wanted || shown) return;
    shown = [...tracks.keys()].find((t) => t.language === wanted);
    if (!shown) return;
    shown.mode = 'showing';
    void readSubtitles(shown);
  }
  async function readSubtitles(track: TextTrack) {
    if (loaded.has(track)) return;
    loaded.add(track);
    const { url, lang } = tracks.get(track)!;
    try {
      const lines = await parseSubtitleFile(decodeSubtitles(await fetchSubtitles(url), lang));
      if (!lines.length) throw new Error('Nothing in it');
      for (const { start, end, text } of lines) track.addCue(new VTTCue(start, end, text));
    } catch (err) {
      if (signal.aborted) return;
      console.warn('Flecha Watch: subtitles', err);
      loaded.delete(track);
      // Not a choice: the language stays wanted.
      if (shown === track) shown = undefined;
      track.mode = 'disabled';
      toast('These subtitles couldn’t be read');
    }
  }
  video.textTracks.addEventListener(
    'change',
    () => {
      const now = [...tracks.keys()].find((t) => t.mode === 'showing');
      // Listing them fires this too: only a choice is remembered.
      if (now === shown) return;
      shown = now;
      localStorage.setItem(SUBTITLES_KEY, now?.language ?? '');
      if (now) void readSubtitles(now);
    },
    { signal },
  );
  addSubtitles(what.subtitles);
  for (const more of what.moreSubtitles) more.then((list) => !signal.aborted && addSubtitles(list)).catch(() => undefined);

  // ---- the video ----
  let saved = 0;
  let checked = false;
  const listen = (name: string, fn: () => void) => video.addEventListener(name, fn, { signal });
  listen('loadedmetadata', () => {
    if (!what.live && what.start > 0 && what.start < video.duration) video.currentTime = what.start;
  });
  listen('error', () => video.error && void failed(video.error));
  listen('pause', position);
  listen('timeupdate', () => {
    if (Date.now() - saved > SAVE_EVERY_MS) {
      saved = Date.now();
      position();
    }
    // Decoded by now, unless Chromium has no decoder for it: it plays the rest without a word.
    const { webkitVideoDecodedByteCount: picture = 0, webkitAudioDecodedByteCount: sound = 0 } = video as { webkitVideoDecodedByteCount?: number; webkitAudioDecodedByteCount?: number };
    if (checked || video.played.length === 0 || video.played.end(video.played.length - 1) - video.played.start(0) < 3) return;
    checked = true;
    if (picture && !sound) say('No sound', 'This file has none, or in a format Flecha can’t play, such as Dolby or DTS.', [...ways(), dismiss()]);
    else if (sound && !video.videoWidth) say('Only the sound plays', 'The picture is missing, or in a format Flecha can’t play.', [...ways(), dismiss()]);
  });
  listen('ended', () => {
    position();
    if (!what.next) return what.close();
    const { label, play: playNext } = what.next;
    let left = NEXT_SECONDS;
    const count = h('span', { class: 'count' }, String(left));
    const now = button('Play Now', playNext, { class: 'button primary' });
    say('Next episode', label, [now, button('Cancel', () => (clearInterval(timer), what.close())), count], true);
    const timer = setInterval(() => {
      left--;
      count.textContent = String(left);
      if (left > 0) return;
      clearInterval(timer);
      playNext();
    }, 1000);
    signal.addEventListener('abort', () => clearInterval(timer));
  });

  // The controls' own keys work wherever the focus is: K or Space, J and L, F, M, C, P, arrows.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      if (e.key === 'Escape' && !document.fullscreenElement && !(e.target as Element).closest?.('[role=menu]')) what.close();
      else if (e.key === 'n' && what.next) what.next.play();
      else if (!root.contains(e.target as Node)) controller.keyboardShortcutHandler(e);
      else return;
      e.preventDefault();
    },
    { signal },
  );
  // A click pauses; two are for the whole screen, as everywhere.
  controller.addEventListener('dblclick', (e) => {
    if (e.target !== video && e.target !== controller) return;
    controller.dispatchEvent(new CustomEvent(document.fullscreenElement ? 'mediaexitfullscreenrequest' : 'mediaenterfullscreenrequest', { bubbles: true, composed: true }));
  });
  window.addEventListener('pagehide', position, { signal });

  navigator.mediaSession.metadata = new MediaMetadata({ title: what.detail || what.heading, artist: what.detail ? what.heading : '' });
  navigator.mediaSession.setActionHandler('nexttrack', what.next ? what.next.play : null);

  stop = () => {
    position();
    ended.abort();
    stop = undefined;
    video.pause();
    video.removeAttribute('src');
    video.load();
    root.hidden = true;
    root.replaceChildren();
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.setActionHandler('nexttrack', null);
  };
  video.src = what.url;
  video.focus();
}
