/**
 * Automatic subtitles in the native host: takes the sound the shell sends (live, from a page), or a
 * whole recording, finds the speech in it (speech.ts) and has whisper.cpp write it down
 * (whisper.ts). Everything stays on this computer, and nothing is kept: a recording that has to be
 * on the disk for FFmpeg is there only while it's read.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODELS_URL, MOST_RECORDED, OFFERED_MODELS, pickModel, surestLanguage, wordsOf, type Heard, type SubtitleOptions, type SubtitlePrefs, type SubtitlesAsk, type SubtitlesSay, type SubtitlesStatus } from '../shared/subtitles';
import { Cutter, LIVE, RATE, RECORDING, lengthOf, type Piece, type VoiceDetector } from './speech';
import { Problem, WhisperServer, downloadModel, findModels, findProgram, modelAt, removeModel, soundOf, type ModelFolder } from './whisper';

export interface SubtitlesEnvironment {
  say(message: SubtitlesSay): void;
  /** A new voice detector for each stream. */
  detector(): Promise<VoiceDetector>;
  /** Flecha's own models first, then those of other apps. */
  folders: ModelFolder[];
}

/** A piece being said is written down again once it has grown by this much, in ms. */
const DRAFT_EVERY = 1300;
/** Pieces waiting while whisper can't keep up: beyond this the oldest are dropped, to stay near the present. */
const MOST_WAITING = 3;
/** Folders for recordings left by a host that was killed. */
const TEMP = 'flecha-subtitles-';

export class Subtitles {
  private env: SubtitlesEnvironment;
  private server: WhisperServer;
  private live: Live | undefined;
  private recording: Recording | undefined;
  private download: AbortController | undefined;
  private mostRecorded: number;

  constructor(env: SubtitlesEnvironment, server = new WhisperServer(), mostRecorded = MOST_RECORDED) {
    this.env = env;
    this.server = server;
    this.mostRecorded = mostRecorded;
  }

  status(prefs: SubtitlePrefs): SubtitlesStatus {
    const models = findModels(this.env.folders, prefs.file);
    return {
      engine: findProgram('whisper-server'),
      ffmpeg: findProgram('ffmpeg'),
      models,
      model: pickModel(models, prefs)?.path,
      platform: process.platform,
      badFile: !!prefs.file && !models.some((m) => m.path === prefs.file),
    };
  }

  removeModel(file: string) {
    removeModel(this.env.folders[0].path, file);
  }

  async take(ask: SubtitlesAsk) {
    if (ask.op === 'live') {
      this.live?.stop();
      const live = new Live(ask.id, ask.options, this.server, this.env);
      this.live = live;
      await this.guard(ask.id, () => live.start());
    } else if (ask.op === 'audio') {
      if (this.live?.id === ask.id) this.live.hear(ask);
    } else if (ask.op === 'pause') {
      if (this.live?.id === ask.id) this.live.pause();
    } else if (ask.op === 'jump') {
      if (this.live?.id === ask.id) this.live.jump(ask.epoch);
    } else if (ask.op === 'file') {
      this.recording?.stop();
      const recording = new Recording(ask, this.server, this.env, this.mostRecorded);
      this.recording = recording;
      await this.guard(ask.id, () => recording.run());
      if (this.recording === recording) this.recording = undefined;
    } else if (ask.op === 'part') {
      if (this.recording?.id === ask.id) this.recording.part(ask.data, ask.last);
    } else if (ask.op === 'stop') {
      if (this.live?.id === ask.id) this.live = void this.live.stop();
      if (this.recording?.id === ask.id) this.recording = void this.recording.stop();
      if (!this.live && !this.recording) this.server.stop();
    } else if (ask.op === 'download') await this.fetchModel(ask.model);
    else if (ask.op === 'cancelDownload') this.download?.abort();
  }

  private async guard(id: number, run: () => Promise<void>) {
    try {
      await run();
    } catch (err) {
      const { problem, message } = err instanceof Problem ? err : { problem: 'engine' as const, message: err instanceof Error ? err.message : String(err) };
      this.env.say({ op: 'problem', id, problem, detail: message || undefined });
    }
  }

  private async fetchModel(id: string) {
    const model = OFFERED_MODELS.find((m) => m.id === id);
    if (!model || this.download) return;
    const control = (this.download = new AbortController());
    const said = { op: 'download' as const, model: id, size: model.size };
    let received = 0;
    let told = 0;
    try {
      await downloadModel(
        model,
        MODELS_URL,
        this.env.folders[0].path,
        (now) => {
          received = now;
          if (now - told < model.size / 200) return;
          told = now;
          this.env.say({ ...said, received });
        },
        control.signal,
      );
      this.env.say({ ...said, received: model.size, done: true });
    } catch (err) {
      // Cancelled: over, and nothing to say about it.
      if (control.signal.aborted) this.env.say({ ...said, received: 0, done: true });
      else {
        const { problem, message } = err instanceof Problem ? err : { problem: 'download' as const, message: String(err) };
        this.env.say({ ...said, received, problem, detail: message || undefined });
      }
    } finally {
      this.download = undefined;
    }
  }

  stop() {
    this.live?.stop();
    this.recording?.stop();
    this.download?.abort();
    this.server.stop();
  }
}

/** One language is kept once whisper was sure of it: piece by piece, it would guess wrong now and then. */
class Language {
  private known: string | undefined;
  private doubts = 0;
  constructor(chosen: string | undefined) {
    this.known = chosen;
    this.chosen = !!chosen;
  }
  private chosen: boolean;

  get code() {
    return this.known;
  }

  learn(heard: Heard, seconds: number) {
    if (this.chosen) return;
    if (!this.known) {
      // A word or two isn't enough to go by.
      if (seconds >= 2) this.known = surestLanguage(heard);
      return;
    }
    // The text got implausible twice in a row: the video may have changed language, so ask again.
    const logprobs = (heard.segments ?? []).map((s) => s.avg_logprob ?? 0);
    this.doubts = logprobs.length && Math.max(...logprobs) < -0.8 ? this.doubts + 1 : 0;
    if (this.doubts >= 2) [this.known, this.doubts] = [undefined, 0];
  }
}

/** What a page plays, written down as it plays. */
class Live {
  readonly id: number;
  private epoch = 0;
  private cutter: Cutter | undefined;
  private language: Language;
  private waiting: Piece[] = [];
  /** What whisper is at; whisper-server stops working on what nobody waits for any more. */
  private asked: { final: boolean; since: number; control: AbortController } | undefined;
  private over = new AbortController();
  /** How far the piece being said was written down last, in ms. */
  private drafted = { piece: 0, length: 0 };
  private lastTook = 0;
  private options: SubtitleOptions;
  private server: WhisperServer;
  private env: SubtitlesEnvironment;

  constructor(id: number, options: SubtitleOptions, server: WhisperServer, env: SubtitlesEnvironment) {
    this.id = id;
    this.options = options;
    this.server = server;
    this.env = env;
    this.language = new Language(options.language);
  }

  async start() {
    if (!modelAt(this.options.model)) throw new Problem('no-model');
    this.cutter = new Cutter(await this.env.detector(), LIVE);
    await this.server.start(this.options.model);
    if (!this.over.signal.aborted) this.env.say({ op: 'ready', id: this.id });
  }

  hear({ epoch, at, pcm }: Extract<SubtitlesAsk, { op: 'audio' }>) {
    if (!this.cutter || epoch !== this.epoch) return;
    this.queue(this.cutter.push(samplesOf(pcm), at));
  }

  /** All that was said is written down now, and again with the rest if the player goes on from here. */
  pause() {
    const open = this.cutter?.open;
    if (!open) return;
    this.drafted = { piece: open.number, length: lengthOf(open.samples) * 1000 };
    this.queue([open]);
  }

  jump(epoch: number) {
    this.epoch = epoch;
    this.waiting = [];
    this.asked?.control.abort();
    this.cutter?.drop();
  }

  stop() {
    this.over.abort();
    this.waiting = [];
    this.asked?.control.abort();
  }

  private queue(pieces: Piece[]) {
    this.waiting.push(...pieces);
    // A draft that has only begun gives way to the finished piece, or a slow computer falls behind.
    if (pieces.length && this.asked && !this.asked.final && Date.now() - this.asked.since < this.lastTook / 2) this.asked.control.abort();
    if (this.waiting.length > MOST_WAITING) this.waiting.splice(0, this.waiting.length - MOST_WAITING);
    void this.work();
  }

  /** One piece at a time: a finished one first, else the one being said, if there's enough new. */
  private async work() {
    if (this.asked || this.over.signal.aborted) return;
    let piece = this.waiting.shift();
    const final = !!piece;
    if (!piece) {
      const open = this.cutter?.open;
      const length = open ? lengthOf(open.samples) * 1000 : 0;
      const before = open && this.drafted.piece === open.number ? this.drafted.length : 0;
      // On a slow computer, less often: whisper should be free when the piece ends.
      if (!open || length - before < Math.max(DRAFT_EVERY, this.lastTook * 1.5)) return;
      this.drafted = { piece: open.number, length };
      piece = open;
    }
    const epoch = this.epoch;
    const since = Date.now();
    const control = new AbortController();
    this.asked = { final, since, control };
    try {
      // Up already, unless nothing played for a while: then the model loads again.
      await this.server.start(this.options.model);
      const heard = await this.server.ask({ samples: piece.samples, draft: !final, language: this.language.code, translate: this.options.translate, signal: control.signal });
      const seconds = lengthOf(piece.samples);
      this.lastTook = Date.now() - since;
      if (final) this.language.learn(heard, seconds);
      if (epoch === this.epoch && !this.over.signal.aborted) {
        this.env.say({
          op: 'heard',
          id: this.id,
          epoch,
          piece: piece.number,
          final,
          at: piece.at,
          length: seconds,
          words: wordsOf(heard, seconds, piece.voiced),
          language: this.language.code,
          took: this.lastTook,
        });
      }
    } catch (err) {
      if (!control.signal.aborted) {
        this.stop();
        this.env.say({ op: 'problem', id: this.id, problem: err instanceof Problem ? err.problem : 'engine', detail: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      this.asked = undefined;
    }
    void this.work();
  }
}

/** A whole recording, written down in one go. */
class Recording {
  readonly id: number;
  private ask: Extract<SubtitlesAsk, { op: 'file' }>;
  private server: WhisperServer;
  private env: SubtitlesEnvironment;
  private over = new AbortController();
  private folder: string | undefined;
  /** Parts that came and weren't used yet; `undefined` at the end. */
  private parts: Array<Buffer | undefined> = [];
  private wake: (() => void) | undefined;
  private most: number;

  constructor(ask: Extract<SubtitlesAsk, { op: 'file' }>, server: WhisperServer, env: SubtitlesEnvironment, most: number) {
    this.most = most;
    this.id = ask.id;
    this.ask = ask;
    this.server = server;
    this.env = env;
  }

  part(data: string, last: boolean) {
    if (data) this.parts.push(Buffer.from(data, 'base64'));
    if (last) this.parts.push(undefined);
    this.wake?.();
  }

  /** The file goes here and now: the host may exit right after this, before run() gets to its end. */
  stop() {
    this.over.abort();
    this.wake?.();
    this.discard();
  }

  private discard() {
    try {
      if (this.folder) fs.rmSync(this.folder, { recursive: true, force: true });
    } catch {
      // Windows keeps a file that is open: run() tries again once it's closed, and the next host after that.
    }
  }

  /** The parts as they come, asking for the next one when one is used. */
  private async *incoming(): AsyncGenerator<Buffer> {
    for (;;) {
      if (this.over.signal.aborted) return;
      if (!this.parts.length) {
        await new Promise<void>((resolve) => (this.wake = resolve));
        this.wake = undefined;
        continue;
      }
      const part = this.parts.shift();
      if (!part) return;
      yield part;
      if (!this.over.signal.aborted) this.env.say({ op: 'next', id: this.id });
    }
  }

  private async *sound(): AsyncGenerator<Int16Array> {
    if (this.ask.from === 'pcm') {
      for await (const part of this.incoming()) yield new Int16Array(new Uint8Array(part).buffer, 0, part.length >> 1);
      return;
    }
    const ffmpeg = findProgram('ffmpeg');
    if (!ffmpeg) throw new Problem('unreadable', 'FFmpeg isn’t installed');
    let file = this.ask.path ?? '';
    if (this.ask.from === 'bytes') {
      // Its index is often at the end, so FFmpeg needs all of the file before it starts.
      if (this.over.signal.aborted) return;
      this.folder = fs.mkdtempSync(path.join(os.tmpdir(), `${TEMP}${process.pid}-`));
      file = path.join(this.folder, 'recording');
      const out = await fs.promises.open(file, 'w', 0o600);
      let size = 0;
      try {
        for await (const part of this.incoming()) {
          size += part.length;
          if (size > this.most) throw new Problem('too-big');
          await out.appendFile(part);
        }
      } catch (err) {
        throw (err as NodeJS.ErrnoException).code === 'ENOSPC' ? new Problem('no-room') : err;
      } finally {
        await out.close();
      }
      if (this.over.signal.aborted) return;
    } else if (!path.isAbsolute(file)) throw new Problem('unreadable');
    yield* soundOf(ffmpeg, file, this.over.signal);
  }

  async run() {
    const { options, duration } = this.ask;
    if (!modelAt(options.model)) throw new Problem('no-model');
    const { signal } = this.over;
    const language = new Language(options.language);
    // Together: the model loads while the file comes in.
    void this.server.start(options.model).catch(() => undefined);
    const cutter = new Cutter(await this.env.detector(), RECORDING);
    let done = 0;
    try {
      const write = async (piece: Piece) => {
        await this.server.start(options.model);
        const seconds = lengthOf(piece.samples);
        const heard = await this.server.ask({ samples: piece.samples, language: language.code, translate: options.translate, signal });
        language.learn(heard, seconds);
        const from = piece.at / 1000;
        const words = wordsOf(heard, seconds, piece.voiced).map((w) => ({ ...w, from: w.from + from, to: w.to + from }));
        if (!signal.aborted) this.env.say({ op: 'read', id: this.id, words, at: from + seconds, duration, language: language.code });
      };
      for await (const samples of this.sound()) {
        // A long stretch at a time is fine for the cutter, but not for a cancel to wait for.
        for (let i = 0; i < samples.length; i += RATE) {
          const second = samples.subarray(i, i + RATE);
          for (const piece of cutter.push(second, (done / RATE) * 1000)) await write(piece);
          done += second.length;
          if (signal.aborted) return;
        }
      }
      for (const piece of cutter.end()) await write(piece);
      if (!signal.aborted) this.env.say({ op: 'done', id: this.id });
    } catch (err) {
      if (!signal.aborted) throw err;
    } finally {
      this.discard();
    }
  }
}

/**
 * Deletes the recordings of hosts that were killed before they could. Only folders named as Flecha
 * names them, of this user, and whose host is gone: another profile's may be reading its own.
 */
export function sweepRecordings(temp = os.tmpdir()) {
  let names: string[] = [];
  try {
    names = fs.readdirSync(temp);
  } catch {
    // Nothing to see, nothing to delete.
  }
  for (const name of names) {
    const pid = name.startsWith(TEMP) && /^(\d+)-\w{6}$/.exec(name.slice(TEMP.length))?.[1];
    if (!pid || isRunning(Number(pid))) continue;
    const folder = path.join(temp, name);
    try {
      const { uid } = fs.lstatSync(folder);
      if (!process.getuid || uid === process.getuid()) fs.rmSync(folder, { recursive: true, force: true });
    } catch {
      // Gone already.
    }
  }
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Not ours to signal, but there.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function samplesOf(pcm: string) {
  const bytes = new Uint8Array(Buffer.from(String(pcm), 'base64'));
  return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
}
