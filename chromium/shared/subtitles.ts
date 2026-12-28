/**
 * Automatic subtitles, the parts that need neither a browser nor Node: what whisper.cpp heard
 * made into words, words into the two lines on screen and into timed subtitles, and those into
 * .srt and .vtt files. Also the models Flecha offers to download.
 */

export type SubtitleSize = 'small' | 'medium' | 'large' | 'huge';

/** Settings › Subtitles. */
export interface SubtitlePrefs {
  /** A language's code, or nothing to recognize it. */
  language?: string;
  /** Subtitles in English, whatever is spoken. */
  translate?: boolean;
  size?: SubtitleSize;
  /** The model file to use; the best of those found without it. */
  model?: string;
  /** A model file the person pointed to, wherever it is. */
  file?: string;
  /** An engine and a model were there last time, so the sidebar may offer subtitles. */
  ready?: boolean;
}

/** A model file on this computer. */
export interface FoundModel {
  path: string;
  /** "ggml-small.bin" → "small". */
  id: string;
  size: number;
  /** Downloaded by Flecha, which may delete it again. */
  own?: boolean;
  /** The app whose folder it is in, by name. */
  app?: string;
}

/** What Settings shows, and what a request for subtitles checks first. */
export interface SubtitlesStatus {
  /** Where whisper.cpp's whisper-server is. */
  engine?: string;
  ffmpeg?: string;
  models: FoundModel[];
  /** The one that would be used. */
  model?: string;
  platform: string;
  /** The model file the person pointed to isn't one, or is gone. */
  badFile?: boolean;
}

// ---- models ------------------------------------------------------------------------------

export interface OfferedModel {
  id: string;
  name: string;
  /** In bytes, as the server says. */
  size: number;
  sha256: string;
  note: string;
}

/** The files are fetched at this version of the repository, the one the checksums are of. */
export const MODELS_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/';

/** whisper.cpp's own conversions of OpenAI's models, all of them for about a hundred languages. */
export const OFFERED_MODELS: OfferedModel[] = [
  { id: 'base', name: 'Base', size: 147_951_465, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe', note: 'The quickest, for older computers. Makes more mistakes.' },
  { id: 'small', name: 'Small', size: 487_601_967, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b', note: 'Good for live subtitles on most computers.' },
  { id: 'large-v3-turbo-q5_0', name: 'Large Turbo, compressed', size: 574_041_195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2', note: 'The most accurate that still keeps up on a recent Mac. Can’t translate.' },
  { id: 'medium-q5_0', name: 'Medium, compressed', size: 539_212_467, sha256: '19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f', note: 'More accurate than Small, and slower. Can translate.' },
];

export const modelFile = (id: string) => `ggml-${id}.bin`;

/** Best first for live subtitles: accurate, and quick enough to keep up. */
const PREFERRED = ['small', 'large-v3-turbo-q5_0', 'large-v3-turbo-q8_0', 'small-q8_0', 'small-q5_1', 'large-v3-turbo', 'medium-q5_0', 'medium-q8_0', 'medium', 'base', 'base-q8_0', 'base-q5_1', 'tiny'];

/** ".en" models know English only. */
export const englishOnly = (id: string) => /\.en\b/.test(id);
/** The turbo models were never taught to translate: they answer in the language spoken. */
export const canTranslate = (id: string) => !/turbo/.test(id) && !englishOnly(id);

/** The model picked in Settings if it's still there, else the best one for what's asked. */
export function pickModel(models: FoundModel[], prefs: SubtitlePrefs): FoundModel | undefined {
  const picked = models.find((m) => m.path === prefs.model);
  if (picked) return picked;
  const rank = (m: FoundModel) => {
    const at = PREFERRED.indexOf(m.id);
    const fits = (!englishOnly(m.id) || prefs.language === 'en') && (!prefs.translate || canTranslate(m.id));
    return (fits ? 0 : 1000) + (at < 0 ? PREFERRED.length : at);
  };
  return [...models].sort((a, b) => rank(a) - rank(b))[0];
}

/** whisper's languages people are likely to look for, by code; the page names them in its own language. */
export const LANGUAGES = [
  'ar', 'bg', 'bn', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'gl', 'he', 'hi', 'hr', 'hu', 'id', 'is', 'it', 'ja', 'ko',
  'lt', 'lv', 'ms', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sq', 'sr', 'sv', 'sw', 'ta', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'zh',
];

// ---- words -------------------------------------------------------------------------------

/** One word, and when it is said, in seconds. Its text keeps the space before it, if it has one. */
export interface Word {
  text: string;
  from: number;
  to: number;
}

/** The part of whisper-server's "verbose_json" answer that is read. */
export interface Heard {
  language?: string;
  language_probabilities?: Record<string, number>;
  segments?: Array<{
    text?: string;
    start?: number;
    end?: number;
    avg_logprob?: number;
    no_speech_prob?: number;
    words?: Array<{ word?: string; start?: number; end?: number }>;
  }>;
}

/** Scripts written without spaces: a line may break after any character. */
const UNSPACED = /[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

/** What whisper writes over music and silence: it learned from subtitles, which end like this. */
const PHANTOMS = [
  /amara\.org/i,
  /^sous-titrage\b/i,
  /^sous-titres (réalisés|faits|par)\b/i,
  /^untertitel(ung)? (im auftrag|der|von|des)\b/i,
  /^subt[ií]tulos (realizados|por|creados)\b/i,
  /^sottotitoli (creati|a cura|e revisione)\b/i,
  /^legendas? (pela|por)\b/i,
  /^(subtitles|captions?|transcription|translated) by\b/i,
  /^(字幕|由.*字幕)/,
  /^ご視聴ありがとうございました/,
];
/** The same, but people do say these: only believed when a voice was heard for most of the piece. */
const FAREWELLS = [/^(thanks?|thank you)( so much| very much)? for watching\b/i, /^merci d[’']avoir regardé\b/i, /^(please )?(like and )?subscribe\b/i, /^abonnez-vous\b/i, /^(you|thank you|bye|merci|\.+|…)[.!]*$/i];

/** Whether a line was made up rather than heard. `voiced`: the share of the piece with a voice in it. */
export function isPhantom(text: string, voiced = 1, noSpeech = 0, logprob = 0) {
  const line = text.trim();
  // Sounds, as subtitles note them: [Music], (applause), ♪, *sigh*.
  if (!/[\p{L}\p{N}]/u.test(line) || /^([[(*♪♫][^\])*♪♫]*[\])*♪♫][\s.]*)+$/.test(line)) return true;
  if (PHANTOMS.some((p) => p.test(line))) return true;
  if (voiced < 0.5 && FAREWELLS.some((p) => p.test(line))) return true;
  return noSpeech > 0.6 && logprob < -1;
}

/** The words of an answer, without what whisper made up. `length`: the piece's, in seconds. */
export function wordsOf(heard: Heard, length = Infinity, voiced = 1): Word[] {
  const words: Word[] = [];
  let last = '';
  let repeats = 0;
  for (const segment of heard.segments ?? []) {
    const text = (segment.text ?? '').trim();
    if (!text || isPhantom(text, voiced, segment.no_speech_prob, segment.avg_logprob)) continue;
    // Stuck on one line, as it can be over noise: said twice is plausible, more is not.
    repeats = text === last ? repeats + 1 : 0;
    last = text;
    if (repeats > 1) continue;
    let first = true;
    for (const token of segment.words ?? [{ word: ` ${text}`, start: segment.start, end: segment.end }]) {
      const part = (token.word ?? '').replace(/\s+/g, ' ');
      if (!part.trim()) continue;
      const from = Math.min(token.start ?? 0, length);
      const to = Math.min(Math.max(token.end ?? from, from), length);
      const before = words.at(-1);
      // whisper answers in pieces of words; the next word starts with its space.
      const joins = !first && before && !part.startsWith(' ') && !(UNSPACED.test(part) && UNSPACED.test(before.text));
      if (joins) {
        before.text += part.trimEnd();
        before.to = Math.max(before.to, to);
      } else words.push({ text: first && !part.startsWith(' ') && !UNSPACED.test(part) ? ` ${part}` : part.trimEnd() || part, from, to });
      first = false;
    }
  }
  return words;
}

export const textOf = (words: Word[]) => words.map((w) => w.text).join('').trim();

/** The language of an answer, when whisper was sure enough of it. */
export function surestLanguage(heard: Heard, least = 0.6): string | undefined {
  const [code, probability] = Object.entries(heard.language_probabilities ?? {}).sort((a, b) => b[1] - a[1])[0] ?? [];
  return code !== undefined && probability! >= least ? code : undefined;
}

// ---- what's on screen while it plays --------------------------------------------------------

/** The words of the piece being said: the first `settled` have been corrected once and stay. */
export interface Shown {
  words: Word[];
  settled: number;
}

const plain = (word: Word) => word.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * A piece is transcribed again as it grows, and each time the text differs a little. A word
 * already on screen may change once, with the next, longer result, then it stays, so the text
 * isn't rewritten while it's read. (The idea is whisper_streaming's "local agreement".)
 *
 * `length`: the seconds of sound `next` comes from. A piece can end before its last draft did,
 * where it was cut; the words after that stay on screen until the next piece has them.
 */
export function mergeShown(shown: Shown, next: Word[], length = Infinity): Shown {
  if (!next.length) return shown;
  const merged = joinShown(shown, next);
  const after = shown.words.filter((w) => !isWithin(w, length) && !merged.words.includes(w));
  return { ...merged, words: [...merged.words, ...after] };
}

function joinShown(shown: Shown, next: Word[]): Shown {
  const kept = shown.words.slice(0, shown.settled);
  if (!kept.length) return { words: next, settled: Math.min(shown.words.length, next.length) };
  // Where the kept words end in the new result: at their last words, near the same place.
  let from = -1;
  for (let size = Math.min(3, kept.length); size > 0 && from < 0; size--) {
    const tail = kept.slice(-size).map(plain).join(' ');
    let best = Infinity;
    for (let i = size; i <= next.length; i++) {
      const off = Math.abs(i - kept.length);
      if (off < best && off <= 4 && next.slice(i - size, i).map(plain).join(' ') === tail) [best, from] = [off, i];
    }
  }
  // Heard differently altogether: go on from the same moment.
  if (from < 0) {
    const end = kept.at(-1)!.to;
    from = next.findIndex((w) => (w.from + w.to) / 2 > end);
    if (from < 0) from = next.length;
  }
  const words = [...kept, ...next.slice(from)];
  return { words, settled: Math.max(shown.settled, Math.min(shown.words.length, words.length)) };
}

const isWithin = (word: Word, length: number) => (word.from + word.to) / 2 <= length;

/** What stays of a piece of `length` seconds once the next one begins: words after its end come again. */
export const wordsWithin = (words: Word[], length: number) => words.filter((w) => isWithin(w, length));

/** Characters in a line: the usual limit for subtitles. Scripts with wide characters take half. */
export const LINE = 42;

const widthOf = (text: string) => [...text].reduce((sum, c) => sum + (UNSPACED.test(c) || /[\uac00-\ud7af]/.test(c) ? 2 : 1), 0);

/** Words filled into lines from the first one on, so a line that is full never changes as words follow. */
export function fillLines(words: Word[], width = LINE): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && widthOf(line) + widthOf(word.text) > width) {
      lines.push(line);
      line = '';
    }
    line += line ? word.text : word.text.trimStart();
  }
  if (line) lines.push(line);
  return lines;
}

// ---- subtitles with their times ------------------------------------------------------------

export interface Cue {
  from: number;
  to: number;
  text: string;
}

const SENTENCE_END = /[.!?…。！？؟]["»”’)]*$/;
const CLAUSE_END = /[,;:،、，；：]["»”’)]*$/;
/** A subtitle's longest stay, and the pause after which the next words are another one, in seconds. */
const LONGEST = 6;
const PAUSE = 0.8;

/** Two lines of about the same length, the break after a comma if there is one near the middle. */
export function twoLines(words: Word[], width = LINE): string {
  const text = textOf(words);
  if (widthOf(text) <= width) return text;
  let best = text;
  let cost = Infinity;
  for (let i = 1; i < words.length; i++) {
    const [a, b] = [textOf(words.slice(0, i)), textOf(words.slice(i))];
    const over = Math.max(0, widthOf(a) - width) + Math.max(0, widthOf(b) - width);
    const here = over * 10 + Math.abs(widthOf(a) - widthOf(b)) - (CLAUSE_END.test(a) || SENTENCE_END.test(a) ? 12 : 0);
    if (here < cost) [best, cost] = [`${a}\n${b}`, here];
  }
  return best;
}

/** Words as subtitles of two lines at most, each ending where the sentence or the breath does. */
export function cuesFrom(words: Word[], width = LINE): Cue[] {
  const cues: Cue[] = [];
  let cue: Word[] = [];
  const close = () => {
    if (cue.length) cues.push({ from: cue[0].from, to: cue.at(-1)!.to, text: twoLines(cue, width) });
    cue = [];
  };
  for (const word of words) {
    const text = textOf(cue);
    const size = widthOf(text);
    if (cue.length) {
      const breath = word.from - cue.at(-1)!.to > PAUSE;
      const full = size + widthOf(word.text) > width * 2 - 4 || word.to - cue[0].from > LONGEST;
      const ended = SENTENCE_END.test(text) && size > width / 2;
      const clause = CLAUSE_END.test(text) && size > width * 1.4;
      if (breath || full || ended || clause) close();
    }
    cue.push(word);
  }
  close();
  // Long enough to be read, without running into the next one.
  return cues.map((c, i) => {
    const wanted = Math.max(c.to, c.from + Math.max(1, c.text.length / 20));
    return { ...c, to: Math.max(c.from + 0.1, Math.min(wanted, cues[i + 1]?.from ?? Infinity)) };
  });
}

/** Adds words to those kept, in place of any said at the same moments (a passage played again). */
export function keepWords(kept: Word[], more: Word[]): Word[] {
  if (!more.length) return kept;
  const [from, to] = [more[0].from, more.at(-1)!.to];
  return [...kept.filter((w) => w.to <= from || w.from >= to), ...more].sort((a, b) => a.from - b.from);
}

// ---- files -------------------------------------------------------------------------------

function clock(seconds: number, mark: ',' | '.') {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(ms / 3_600_000))}:${two(Math.floor(ms / 60_000) % 60)}:${two(Math.floor(ms / 1000) % 60)}${mark}${String(ms % 1000).padStart(3, '0')}`;
}

/** A line can't be empty or look like a time in either format. */
const safe = (text: string) => text.replace(/-->/g, '→').replace(/\n{2,}/g, '\n').trim();

export function toSrt(cues: Cue[]): string {
  return cues.map((c, i) => `${i + 1}\n${clock(c.from, ',')} --> ${clock(c.to, ',')}\n${safe(c.text)}\n`).join('\n');
}

export function toVtt(cues: Cue[]): string {
  const escaped = (text: string) => safe(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `WEBVTT\n\n${cues.map((c) => `${clock(c.from, '.')} --> ${clock(c.to, '.')}\n${escaped(c.text)}\n`).join('\n')}`;
}

/** A page's title as a file name: no path, nothing a disk refuses. */
export function fileName(title: string, extension: 'srt' | 'vtt', language?: string) {
  const clean = title
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|~]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '');
  // Whole characters, and few enough for a disk's 255 bytes even where each takes three.
  const name = [...clean].slice(0, 80).join('').replace(/[. ]+$/, '');
  return `${name || 'Subtitles'}${language ? `.${language}` : ''}.${extension}`;
}

// ---- times -------------------------------------------------------------------------------

/** What the player's clock said at a moment, and how fast it was going (0 while paused). */
export interface Anchor {
  /** Date.now() */
  wall: number;
  media: number;
  rate: number;
}

/** Where the player was at a moment, from the last thing known before it. */
export function mediaTime(anchors: Anchor[], wall: number): number {
  let anchor = anchors[0];
  for (const a of anchors) {
    if (a.wall > wall) break;
    anchor = a;
  }
  if (!anchor) return 0;
  return Math.max(0, anchor.media + ((wall - anchor.wall) / 1000) * anchor.rate);
}

// ---- sound, as text ------------------------------------------------------------------------

/** 16-bit samples in base64: messages to the native host are JSON. */
export function encodeSamples(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  return encodeBytes(bytes);
}

export function encodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// ---- what the shell and the host say ---------------------------------------------------------

export interface SubtitleOptions {
  /** The model file. */
  model: string;
  language?: string;
  translate?: boolean;
}

export type SubtitlesAsk =
  | { op: 'live'; id: number; options: SubtitleOptions }
  /** Sound from a page: 16 kHz mono, `at` the moment (Date.now()) of its first sample. */
  | { op: 'audio'; id: number; epoch: number; at: number; pcm: string }
  /** The player paused: what was said so far is to be written down. */
  | { op: 'pause'; id: number }
  /** The player jumped or changed video: what was being said is dropped. */
  | { op: 'jump'; id: number; epoch: number }
  /** A whole recording: a file on this disk, or one whose bytes or sound follow, one part at a time. */
  | { op: 'file'; id: number; options: SubtitleOptions; from: 'path' | 'bytes' | 'pcm'; path?: string; duration?: number }
  | { op: 'part'; id: number; data: string; last: boolean }
  | { op: 'stop'; id: number }
  | { op: 'download'; model: string }
  | { op: 'cancelDownload' };

/** The most of a recording that is put on the disk for FFmpeg, in bytes: hours of video, but not a server that never stops sending. */
export const MOST_RECORDED = 4 * 1024 ** 3;

export type SubtitlesProblem = 'no-engine' | 'no-model' | 'engine' | 'unreadable' | 'no-sound' | 'no-room' | 'too-big' | 'download' | 'checksum';

export type SubtitlesSay =
  /** The engine is up, and listening. */
  | { op: 'ready'; id: number }
  /** Words of the piece that began at `at` and lasts `length` seconds so far; `final` when it's over. Times are from its start. */
  | { op: 'heard'; id: number; epoch: number; piece: number; final: boolean; at: number; length: number; words: Word[]; language?: string; took: number }
  /** The words of one more stretch of a recording, with their times in it, and how far it got. */
  | { op: 'read'; id: number; words: Word[]; at: number; duration?: number; language?: string }
  /** The next part may come. */
  | { op: 'next'; id: number }
  | { op: 'done'; id: number }
  | { op: 'problem'; id: number; problem: SubtitlesProblem; detail?: string }
  | { op: 'download'; model: string; received: number; size: number; done?: boolean; problem?: SubtitlesProblem; detail?: string };
