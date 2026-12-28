/**
 * whisper.cpp (ggml-org/whisper.cpp, MIT), as the program the person has: finding it, FFmpeg
 * and the models on this computer, running its server while it's used, and downloading a model
 * when asked to. Nothing here is started or fetched on its own.
 *
 * A server rather than one whisper-cli per piece: the model stays loaded, so a few seconds of
 * speech take well under a second instead of three.
 *
 * whisper-server lets every web page read its answers (Access-Control-Allow-Origin: *), so it is
 * out of their reach: it listens on 127.0.0.1 only, on a random port, and answers nothing but
 * 404 outside a path nobody can guess.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { modelFile, type FoundModel, type Heard, type OfferedModel, type SubtitlesProblem } from '../shared/subtitles';
import { lengthOf, wav } from './speech';

const IS_WINDOWS = process.platform === 'win32';

/** What went wrong, for the shell to put in words. */
export class Problem extends Error {
  problem: SubtitlesProblem;
  constructor(problem: SubtitlesProblem, detail = '') {
    super(detail);
    this.problem = problem;
  }
}

// ---- what's on this computer ----------------------------------------------------------------

/** Where programs are. The browser starts the host without the shell's PATH, so Homebrew's folders are named. */
export function programFolders(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const named = IS_WINDOWS
    ? [path.join(env.LOCALAPPDATA ?? home, 'Microsoft', 'WinGet', 'Links'), path.join(home, 'scoop', 'shims')]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin', '/opt/local/bin', path.join(home, '.local', 'bin'), '/usr/bin'];
  return [...new Set([...named, ...(env.PATH ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir))])];
}

export function findProgram(name: string, folders = programFolders()): string | undefined {
  for (const folder of folders) {
    const file = path.join(folder, IS_WINDOWS ? `${name}.exe` : name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // Not in this one.
    }
  }
  return undefined;
}

export interface ModelFolder {
  path: string;
  /** Whose it is; nothing for Flecha's own. */
  app?: string;
}

/** `appSupport`: ~/Library/Application Support and its like (browserImport.ts). */
export function modelFolders(own: string, appSupport: (...parts: string[]) => string, home = os.homedir()): ModelFolder[] {
  return [
    { path: own },
    { path: appSupport('superwhisper'), app: 'Superwhisper' },
    { path: appSupport('MacWhisper', 'models'), app: 'MacWhisper' },
    { path: appSupport('com.prakashjoshipax.VoiceInk', 'WhisperModels'), app: 'VoiceInk' },
    { path: appSupport('whisper-cpp-models'), app: 'whisper.cpp' },
    { path: path.join(home, 'whisper.cpp', 'models'), app: 'whisper.cpp' },
    { path: path.join(home, '.cache', 'whisper.cpp'), app: 'whisper.cpp' },
  ];
}

/** Every whisper.cpp model file starts with this ("ggml", as a number). */
const MAGIC = 0x67676d6c;
/** The smallest model is 30 MB; voice detectors and files for tests have the same format. */
const SMALLEST = 20_000_000;

/** A model file, if that's what it is: only its first bytes are read. */
export function modelAt(file: string, smallest = SMALLEST): FoundModel | undefined {
  try {
    const { size } = fs.statSync(file);
    if (size < smallest) return undefined;
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(4);
      fs.readSync(fd, head, 0, 4, 0);
      if (head.readUInt32LE(0) !== MAGIC) return undefined;
    } finally {
      fs.closeSync(fd);
    }
    return { path: file, id: path.basename(file).replace(/^ggml-/, '').replace(/\.bin$/, ''), size };
  } catch {
    return undefined;
  }
}

export function findModels(folders: ModelFolder[], file?: string, smallest = SMALLEST): FoundModel[] {
  const found: FoundModel[] = [];
  const add = (at: string, more: Partial<FoundModel>) => {
    const model = !found.some((m) => m.path === at) && modelAt(at, smallest);
    if (model) found.push({ ...model, ...more });
  };
  if (file) add(file, {});
  for (const folder of folders) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(folder.path);
    } catch {
      continue;
    }
    for (const name of names.sort()) if (/^ggml-.+\.bin$/.test(name) && !/silero|vad/i.test(name)) add(path.join(folder.path, name), folder.app ? { app: folder.app } : { own: true });
  }
  return found;
}

// ---- the server ------------------------------------------------------------------------------

/** How long the model may take to load. */
const START_TIMEOUT = 120_000;
/** A server nobody asks anything of for this long is stopped: a model holds a lot of memory. */
const IDLE_STOP = 90_000;

/**
 * Runs a program that ends with this one, however this one ends: the shell between them waits
 * for its input to close, which even a crash does, and takes the program down.
 */
export function spawnTied(program: string, args: string[]): ChildProcess {
  const stdio: ['pipe', 'ignore', 'pipe'] = ['pipe', 'ignore', 'pipe'];
  if (IS_WINDOWS) return spawn(program, args, { stdio, windowsHide: true, cwd: os.tmpdir() });
  const script = 'exec 3<&0; "$@" </dev/null 3<&- & p=$!; { cat <&3 >/dev/null; kill $p; } 2>/dev/null & exec 3<&-; wait $p';
  return spawn('/bin/sh', ['-c', script, 'flecha-subtitles', program, ...args], { stdio, cwd: '/' });
}

/** Stops what spawnTied started. */
export function endTied(child: ChildProcess) {
  if (IS_WINDOWS) child.kill();
  else child.stdin?.end();
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

export interface Ask {
  samples: Int16Array;
  language?: string;
  translate?: boolean;
  /** Soon rather than exact: the finished piece is asked for again. */
  draft?: boolean;
  signal?: AbortSignal;
}

export class WhisperServer {
  private child: ChildProcess | undefined;
  private url = '';
  private model = '';
  private starting: Promise<void> | undefined;
  /** Counts the stops, so a start that was overtaken by one gives up. */
  private stops = 0;
  private idle: NodeJS.Timeout | undefined;
  private asking = 0;
  private program: () => string | undefined;

  constructor(program = () => findProgram('whisper-server')) {
    this.program = program;
  }

  /** Runs with this model, starting or restarting only if it has to; resolves once it is loaded. */
  start(model: string): Promise<void> {
    if (this.starting && this.model === model) return this.starting;
    this.stop();
    this.model = model;
    const starting = this.launch(model);
    this.starting = starting;
    starting.catch(() => this.starting === starting && this.stop());
    return starting;
  }

  private async launch(model: string) {
    const program = this.program();
    if (!program) throw new Problem('no-engine');
    const stops = this.stops;
    const port = await freePort();
    if (this.stops !== stops) throw new Problem('engine', 'Stopped');
    // 128 random bits in every address: a page that scans the ports finds nothing to talk to.
    const secret = randomBytes(16).toString('hex');
    const threads = String(Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 2))));
    const child = spawnTied(program, ['--host', '127.0.0.1', '--port', String(port), '--request-path', `/${secret}`, '-m', model, '-t', threads]);
    this.child = child;
    this.url = `http://127.0.0.1:${port}/${secret}`;
    let log = '';
    child.stderr?.on('data', (data: Buffer) => (log = (log + data.toString()).slice(-2000)));
    child.stdin?.on('error', () => undefined);
    let gone = false;
    const ended = () => {
      gone = true;
      if (this.child === child) this.stop();
    };
    child.on('exit', ended);
    child.on('error', ended);
    const until = Date.now() + START_TIMEOUT;
    while (Date.now() < until) {
      if (gone || this.child !== child) throw new Problem('engine', lastWords(log));
      // Older servers have no /health: any answer means the model is loaded, as they listen after.
      const status = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.status, () => 0);
      if (status && status !== 503) return this.rest();
      await new Promise((r) => setTimeout(r, 100));
    }
    this.stop();
    throw new Problem('engine', 'It didn’t start in two minutes');
  }

  /** What whisper hears in a piece. */
  async ask({ samples, language, translate, draft, signal }: Ask): Promise<Heard> {
    if (!this.child) throw new Problem('engine', 'Stopped');
    clearTimeout(this.idle);
    this.asking++;
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wav(samples))], { type: 'audio/wav' }), 'piece.wav');
      form.append('response_format', 'verbose_json');
      form.append('temperature', '0');
      form.append('language', language ?? 'auto');
      form.append('translate', String(!!translate));
      // Sounds in brackets and the like are never said.
      form.append('suppress_nst', 'true');
      // How sure it is of the language takes a second look at the sound: only while that's the question.
      form.append('no_language_probabilities', String(!!language));
      // Whisper always looks at 30 seconds, 1500 steps, however short the piece. Only what a draft
      // needs, with room to spare, is a quarter quicker; less than that and it mishears.
      if (draft) form.append('audio_ctx', String(Math.min(1500, Math.max(512, Math.ceil(lengthOf(samples) * 50) + 192))));
      const answer = await fetch(`${this.url}/inference`, { method: 'POST', body: form, signal });
      if (!answer.ok) throw new Problem('engine', `whisper-server answered ${answer.status}`);
      return (await answer.json()) as Heard;
    } catch (err) {
      if (err instanceof Problem || signal?.aborted) throw err;
      throw new Problem('engine', err instanceof Error ? err.message : String(err));
    } finally {
      this.asking--;
      this.rest();
    }
  }

  private rest() {
    clearTimeout(this.idle);
    if (this.asking || !this.child) return;
    this.idle = setTimeout(() => this.stop(), IDLE_STOP);
    this.idle.unref();
  }

  stop() {
    this.stops++;
    clearTimeout(this.idle);
    const child = this.child;
    this.child = undefined;
    this.starting = undefined;
    if (child) endTied(child);
  }
}

/** The line of its log that says why it stopped. */
function lastWords(log: string) {
  const lines = log.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.findLast((l) => /error|failed|invalid/i.test(l)) ?? lines.at(-1) ?? 'It stopped').slice(0, 200);
}

// ---- a recording's sound ------------------------------------------------------------------------

/** The containers and codecs of files on the web. No playlists: those can name other files. */
const CONTAINERS = 'mov,mp4,m4a,matroska,webm,ogg,mp3,aac,wav,flac,avi,mpegts,aiff,caf';
/** Decoders for the sound of such files, by FFmpeg's names; no others are opened, those for pictures included. */
const DECODERS = 'aac,aac_latm,mp3float,mp3,mp2float,mp2,opus,libopus,vorbis,libvorbis,flac,alac,ac3,eac3,pcm_u8,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_s32be,pcm_f32le,pcm_f32be,pcm_mulaw,pcm_alaw';

/** The limits come before the file: after it, they would be the output's. */
export const soundArgs = (file: string) => [
  ...['-nostdin', '-hide_banner', '-loglevel', 'error'],
  ...['-protocol_whitelist', 'file', '-format_whitelist', CONTAINERS, '-codec_whitelist', DECODERS, '-i', `file:${file}`],
  ...['-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'],
];

/**
 * A file's sound as whisper takes it, a stretch at a time. FFmpeg only gets to read that one
 * file: no network, none of the formats that point elsewhere, and only the decoders it needs.
 */
export async function* soundOf(ffmpeg: string, file: string, signal: AbortSignal): AsyncGenerator<Int16Array> {
  const child = spawn(ffmpeg, soundArgs(file), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const stop = () => child.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  let log = '';
  child.stderr.on('data', (data: Buffer) => (log = (log + data.toString()).slice(-2000)));
  const ended = new Promise<number | null>((resolve) => {
    child.on('close', resolve);
    child.on('error', () => resolve(-1));
  });
  let any = false;
  let odd: Buffer = Buffer.alloc(0);
  try {
    // Read as fast as it's used: FFmpeg waits when nobody takes its output.
    for await (const data of child.stdout as AsyncIterable<Buffer>) {
      const all = odd.length ? Buffer.concat([odd, data]) : data;
      const even = all.length - (all.length % 2);
      odd = Buffer.from(all.subarray(even));
      if (!even) continue;
      any = true;
      yield new Int16Array(new Uint8Array(all.subarray(0, even)).buffer);
    }
    const code = await ended;
    if (signal.aborted) return;
    if (/matches no streams|does not contain any stream/i.test(log) && !any) throw new Problem('no-sound');
    if (code && !any) throw new Problem('unreadable', lastWords(log));
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

// ---- downloading a model --------------------------------------------------------------------------

/**
 * Downloads a model into Flecha's own folder, under a name nothing looks for until its checksum
 * is right. Resolves to its path.
 */
export async function downloadModel(
  model: Pick<OfferedModel, 'id' | 'size' | 'sha256'>,
  from: string,
  folder: string,
  progress: (received: number) => void,
  signal: AbortSignal,
): Promise<string> {
  const file = path.join(folder, modelFile(model.id));
  const part = `${file}.part`;
  fs.mkdirSync(folder, { recursive: true });
  const { bavail, bsize } = fs.statfsSync(folder);
  // Room for it, and some left for everything else.
  if (bavail * bsize < model.size + 500_000_000) throw new Problem('no-room');
  const hash = createHash('sha256');
  const out = await fs.promises.open(part, 'w', 0o600);
  try {
    const answer = await fetch(from + modelFile(model.id), { signal });
    if (!answer.ok || !answer.body) throw new Problem('download', `The server answered ${answer.status}`);
    let received = 0;
    for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
      received += chunk.length;
      if (received > model.size) break;
      hash.update(chunk);
      await out.appendFile(chunk);
      progress(received);
    }
    await out.close();
    if (received !== model.size || hash.digest('hex') !== model.sha256) throw new Problem('checksum');
    fs.renameSync(part, file);
    return file;
  } catch (err) {
    // Closed already when only the checksum was wrong.
    await out.close().catch(() => undefined);
    fs.rmSync(part, { force: true });
    if (err instanceof Problem || signal.aborted) throw err;
    const why = err as NodeJS.ErrnoException;
    throw new Problem(why.code === 'ENOSPC' ? 'no-room' : 'download', (why.cause as Error | undefined)?.message ?? why.message);
  }
}

/** Deletes a model Flecha downloaded: only from its own folder, only a model. */
export function removeModel(folder: string, file: string) {
  const name = path.basename(String(file));
  if (path.join(folder, name) !== path.normalize(String(file)) || !/^ggml-[\w.-]+\.bin$/.test(name)) throw new Error('Not one of Flecha’s models');
  fs.rmSync(path.join(folder, name), { force: true });
}

/** macOS's own file picker. Resolves to nothing when it is cancelled. */
export function chooseModelFile(prompt: string): Promise<string | undefined> {
  if (process.platform !== 'darwin') return Promise.reject(new Error('Choosing a file only works on macOS'));
  const script = ['on run argv', 'activate', 'POSIX path of (choose file with prompt (item 1 of argv))', 'end run'].flatMap((line) => ['-e', line]);
  return new Promise((resolve, reject) => {
    execFile('osascript', [...script, prompt.slice(0, 200)], { timeout: 10 * 60_000 }, (err, stdout, stderr) => {
      // -128 is Cancel, whatever the language of the message.
      if (err) return err.killed || stderr.includes('(-128)') ? resolve(undefined) : reject(new Error(stderr.trim() || err.message));
      resolve(stdout.replace(/\n$/, ''));
    });
  });
}
