/** The host's side of subtitles: cutting speech, finding programs and models, downloading one. Run with `npm test`. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundled first, as the host is: its imports have no extensions, which Node won't resolve.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const outfile = path.join(dir, 'host.cjs');
const source = (name: string) => JSON.stringify(fileURLToPath(new URL(`../../native-host/${name}.ts`, import.meta.url)));
await build({
  stdin: { contents: `export * from ${source('speech')}; export * from ${source('whisper')}; export * from ${source('subtitles')};`, resolveDir: dir },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  define: { 'import.meta.url': '"data:"' },
  outfile,
});
const host = (await import(pathToFileURL(outfile).href)).default;
const { Cutter, FRAME, LIVE, RATE, RECORDING, isPitched, voiceDetector, wav } = host;

// ---- cutting ----------------------------------------------------------------------------

/** A buzz at a voice's pitch, with the loudness of a voice. */
const buzz = (seconds: number, volume = 6000) => Int16Array.from({ length: seconds * RATE }, (_, i) => (((i * 120) / RATE) % 1 < 0.3 ? volume : -volume * 0.4));
const hush = (seconds: number) => new Int16Array(Math.round(seconds * RATE));
let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
const noise = (seconds: number, volume = 6000) => Int16Array.from({ length: seconds * RATE }, () => random() * 2 * volume);
const joined = (...parts: Int16Array[]) => Int16Array.from(parts.flatMap((p) => [...p]));

/** Hears a voice wherever there is a sound: the real detector is tried below. */
const anySound = (frame: Int16Array) => frame.some((s) => Math.abs(s) > 100);

interface Piece {
  number: number;
  samples: Int16Array;
  at: number;
}

function cut(sound: Int16Array, options = LIVE, step = 3200, start = 0): Piece[] {
  const cutter = new Cutter(anySound, options);
  const pieces: Piece[] = [];
  for (let i = 0; i < sound.length; i += step) pieces.push(...cutter.push(sound.subarray(i, i + step), start + (i / RATE) * 1000));
  return [...pieces, ...cutter.end()];
}
const span = (p: Piece) => [p.at / 1000, p.at / 1000 + p.samples.length / RATE];

test('speech is cut at its pauses, and silence is left out', () => {
  const pieces = cut(joined(hush(1), buzz(2), hush(1), buzz(1.5), hush(2)));
  assert.equal(pieces.length, 2);
  const [[a, b], [c, d]] = pieces.map(span);
  // With a little of the silence around, so no word loses its beginning.
  assert.ok(a <= 1 && a > 0.6 && b >= 3 && b < 3.4, `${a}-${b}`);
  assert.ok(c <= 4 && c > 3.5 && d >= 5.5 && d < 5.9, `${c}-${d}`);
  assert.deepEqual(pieces.map((p) => p.number), [1, 2]);
});

test('the pieces are the same however the sound comes', () => {
  const sound = joined(buzz(2), hush(1), buzz(1));
  const spans = (step: number) => cut(sound, LIVE, step).map((p) => span(p).map((s) => s.toFixed(2)));
  assert.deepEqual(spans(3200), spans(777));
});

test('someone who doesn’t pause is cut where it is quietest, with nothing lost', () => {
  const sound = joined(buzz(5.6), buzz(0.2, 200), buzz(5));
  const pieces = cut(sound);
  assert.ok(pieces.length >= 2);
  assert.ok(Math.abs(span(pieces[0])[1] - 5.7) < 0.15, String(span(pieces[0])));
  assert.equal(span(pieces[1])[0].toFixed(2), span(pieces[0])[1].toFixed(2));
  for (const p of pieces) assert.ok(p.samples.length <= (LIVE.longest / 1000) * RATE);
});

test('a recording is cut in longer pieces', () => {
  const sound = joined(...Array.from({ length: 6 }, () => joined(buzz(2), hush(0.5))));
  assert.equal(cut(sound, RECORDING).length, 1);
  assert.equal(cut(sound, LIVE).length, 6);
});

test('a hole in the sound ends the piece: what follows is another passage', () => {
  const cutter = new Cutter(anySound, LIVE);
  assert.equal(cutter.push(buzz(1), 0).length, 0);
  const [before] = cutter.push(buzz(1), 30_000);
  assert.equal(before.at, 0);
  const [later] = cutter.end();
  assert.ok(Math.abs(later.at - 30_000) < 50);
});

test('after a jump nothing said before comes out, and the piece has another number', () => {
  const cutter = new Cutter(anySound, LIVE);
  cutter.push(buzz(2), 0);
  const before = cutter.open.number;
  cutter.drop();
  assert.equal(cutter.open, undefined);
  assert.deepEqual(cutter.end(), []);
  cutter.push(buzz(1), 90_000);
  assert.ok(cutter.open.number > before);
});

test('a click is no speech', () => {
  assert.equal(cut(joined(hush(1), buzz(0.06), hush(1))).length, 0);
});

test('a sudden noise isn’t taken for a voice', async () => {
  const wasm = fs.readFileSync(fileURLToPath(new URL('../../../node_modules/@echogarden/fvad-wasm/fvad.wasm', import.meta.url)));
  const isVoice = await voiceDetector(wasm);
  assert.equal(isVoice(hush(FRAME / RATE)), false);
  const cutter = new Cutter(isVoice, LIVE);
  assert.deepEqual([...cutter.push(hush(1), 0), ...cutter.push(noise(4), 1000), ...cutter.end()], []);
  assert.ok(isPitched(buzz(0.04)));
  assert.ok(!isPitched(noise(0.04)));
});

test('a piece as a WAV file, long enough for whisper', () => {
  const file: Buffer = wav(Int16Array.of(1, -2));
  assert.equal(file.toString('latin1', 0, 4), 'RIFF');
  assert.equal(file.readUInt32LE(24), 16_000);
  assert.deepEqual([file.readInt16LE(44), file.readInt16LE(46)], [1, -2]);
  assert.equal(file.length, 44 + 1.5 * 16_000 * 2);
});

// ---- programs and models ------------------------------------------------------------------

test('programs are found in Homebrew’s folders, without the shell’s PATH', { skip: process.platform === 'win32' }, () => {
  const folders: string[] = host.programFolders({ PATH: '/usr/bin:relative:/opt/tools' }, '/home/me');
  assert.ok(folders.includes('/opt/homebrew/bin') && folders.includes('/usr/local/bin') && folders.includes('/opt/tools'));
  assert.ok(!folders.includes('relative'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'whisper-server'), '', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ffmpeg'), '', { mode: 0o644 });
  assert.equal(host.findProgram('whisper-server', ['/nowhere', bin]), path.join(bin, 'whisper-server'));
  // There, but not a program.
  assert.equal(host.findProgram('ffmpeg', [bin]), undefined);
});

test('FFmpeg is held to one file, its formats and the decoders of sound', () => {
  const args: string[] = host.soundArgs('/tmp/-i http://x');
  const input = args.indexOf('-i');
  assert.equal(args[input + 1], 'file:/tmp/-i http://x');
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
  for (const limit of ['-protocol_whitelist', '-format_whitelist', '-codec_whitelist']) assert.ok(args.indexOf(limit) >= 0 && args.indexOf(limit) < input, limit);
  assert.ok(!/h264|hevc|vp9|av1|hls|concat/.test(args.join(' ')));
});

test('models are told by their first bytes, and voice detectors are left out', () => {
  const own = path.join(dir, 'own');
  const other = path.join(dir, 'other');
  for (const d of [own, other]) fs.mkdirSync(d);
  const ggml = Buffer.concat([Buffer.from('lmgg'), Buffer.alloc(60)]);
  fs.writeFileSync(path.join(own, 'ggml-base.bin'), ggml);
  fs.writeFileSync(path.join(own, 'ggml-small.bin.part'), ggml);
  fs.writeFileSync(path.join(other, 'ggml-small.bin'), ggml);
  fs.writeFileSync(path.join(other, 'ggml-silero-v6.2.0.bin'), ggml);
  fs.writeFileSync(path.join(other, 'ggml-page.bin'), '<!doctype html>'.padEnd(64));
  const pointed = path.join(dir, 'mine.bin');
  fs.writeFileSync(pointed, ggml);
  const found = host.findModels([{ path: own }, { path: path.join(dir, 'nowhere'), app: 'X' }, { path: other, app: 'Superwhisper' }], pointed, 16);
  assert.deepEqual(
    found.map((m: { id: string; app?: string; own?: boolean }) => [m.id, m.app, m.own]),
    [['mine', undefined, undefined], ['base', undefined, true], ['small', 'Superwhisper', undefined]],
  );
  assert.equal(host.modelAt(path.join(other, 'ggml-small.bin')), undefined, 'too small to be a real one');
});

test('only Flecha’s own models can be deleted', () => {
  const own = path.join(dir, 'own');
  assert.throws(() => host.removeModel(own, path.join(dir, 'other', 'ggml-small.bin')));
  assert.throws(() => host.removeModel(own, path.join(own, '..', 'mine.bin')));
  host.removeModel(own, path.join(own, 'ggml-base.bin'));
  assert.ok(!fs.existsSync(path.join(own, 'ggml-base.bin')));
  assert.ok(fs.existsSync(path.join(dir, 'mine.bin')));
});

test('a download is kept only when its size and checksum are right', async () => {
  const body = Buffer.alloc(300_000, 7);
  const server = http.createServer((req, res) => {
    if (req.url === '/ggml-gone.bin') return res.writeHead(404).end();
    if (req.url === '/ggml-slow.bin') return void res.writeHead(200).write(body.subarray(0, 1000));
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const from = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const folder = path.join(dir, 'models');
  const model = { id: 'test', size: body.length, sha256: createHash('sha256').update(body).digest('hex') };
  const get = (change: object, signal = new AbortController().signal, progress: (n: number) => void = () => undefined) => host.downloadModel({ ...model, ...change }, from, folder, progress, signal);
  try {
    const received: number[] = [];
    const file = await get({}, undefined, (n) => received.push(n));
    assert.equal(file, path.join(folder, 'ggml-test.bin'));
    assert.deepEqual(fs.readFileSync(file), body);
    assert.equal(received.at(-1), body.length);
    const problem = (name: string) => (err: { problem?: string }) => err.problem === name;
    await assert.rejects(get({ id: 'bad', sha256: '0'.repeat(64) }), problem('checksum'));
    await assert.rejects(get({ id: 'long', size: body.length - 1 }), problem('checksum'));
    await assert.rejects(get({ id: 'gone' }), problem('download'));
    await assert.rejects(get({ id: 'huge', size: 1e18 }), problem('no-room'));
    const cancel = new AbortController();
    await assert.rejects(get({ id: 'slow' }, cancel.signal, () => cancel.abort()));
    // Nothing half-done is left behind.
    assert.deepEqual(fs.readdirSync(folder), ['ggml-test.bin']);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a program ends with the host, even one that is killed', { skip: process.platform === 'win32' }, async () => {
  const child = host.spawnTied('/bin/sleep', ['60']);
  const ended = new Promise((resolve) => child.on('exit', resolve));
  // What the end of the host does, however it comes: its end of the pipe closes.
  child.stdin.destroy();
  await ended;
});

// ---- all of it, with a whisper that answers what it was given ------------------------------------

const fake = path.join(dir, 'fake-whisper');
fs.writeFileSync(
  `${fake}.mjs`,
  `import http from 'node:http';
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => setTimeout(() => {
    if (!req.url.startsWith(arg('--request-path') + '/')) return res.writeHead(404).end();
    if (req.url.endsWith('/health')) return res.end();
    const body = Buffer.concat(chunks).toString('latin1');
    // How long the piece is, and whether it is a draft.
    const seconds = Math.round(Buffer.concat(chunks).readUInt32LE(body.indexOf('data', body.indexOf('WAVE')) + 4) / 32000);
    const word = (body.includes('audio_ctx') ? 'draft' : 'final') + seconds;
    res.end(JSON.stringify({ language_probabilities: { fr: 0.9 }, segments: [{ text: word, words: [{ word: ' ' + word, start: 0.5, end: 1 }] }] }));
  }, 30));
}).listen(Number(arg('--port')), arg('--host'));`,
);
fs.writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" "${fake}.mjs" "$@"\n`, { mode: 0o755 });
const bigModel = path.join(dir, 'ggml-big.bin');
fs.writeFileSync(bigModel, 'lmgg');
fs.truncateSync(bigModel, 21_000_000);

type Say = { op: string; piece?: number; final?: boolean; at?: number; epoch?: number; language?: string; problem?: string; words?: Array<{ text: string; from: number }> };
function subtitles(program: string | undefined = fake, mostRecorded?: number) {
  const said: Say[] = [];
  const all = new host.Subtitles({ say: (m: Say) => said.push(m), detector: async () => anySound, folders: [{ path: dir }] }, new host.WhisperServer(() => program), mostRecorded);
  const until = async (test: (m: Say) => boolean) => {
    for (let i = 0; i < 400; i++) {
      const found = said.find(test);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Nothing of the kind in ${JSON.stringify(said)}`);
  };
  return { all, said, until };
}
const base64 = (samples: Int16Array) => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');

test('live: drafts while a piece is being said, then the piece, and nothing from before a jump', { skip: process.platform === 'win32' }, async () => {
  const { all, said, until } = subtitles();
  try {
    await all.take({ op: 'live', id: 1, options: { model: bigModel } });
    assert.deepEqual(said, [{ op: 'ready', id: 1 }]);
    const hear = (samples: Int16Array, at: number, epoch = 0) => all.take({ op: 'audio', id: 1, epoch, at, pcm: base64(samples) });
    await hear(buzz(2), 0);
    const draft = await until((m) => m.op === 'heard');
    assert.deepEqual([draft.final, draft.words![0].text, draft.language], [false, ' draft2', undefined]);
    await hear(joined(buzz(1), hush(1)), 2000);
    const piece = await until((m) => !!m.final);
    assert.deepEqual([piece.piece, piece.words![0].text, piece.language], [draft.piece, ' final3', 'fr']);
    // Paused in the middle of a sentence: it's written down, and again in full once it has gone on.
    await hear(buzz(2), 4000);
    await all.take({ op: 'pause', id: 1 });
    const half = await until((m) => !!m.final && m.piece !== piece.piece);
    await hear(joined(buzz(2), hush(1)), 6000);
    const whole = await until((m) => !!m.final && m.piece === half.piece && m !== half);
    assert.deepEqual([half.words![0].text, whole.words![0].text, whole.at], [' final2', ' final4', half.at]);
    // A jump while the next one is being written down.
    await hear(buzz(2), 9000);
    await all.take({ op: 'jump', id: 1, epoch: 1 });
    await hear(joined(buzz(2), hush(1)), 90_000, 1);
    const after = await until((m) => !!m.final && m.epoch === 1);
    assert.ok(Math.abs(after.at! - 90_000) < 50);
    assert.ok(!said.some((m) => m.epoch === 0 && m.piece! > half.piece!));
  } finally {
    all.stop();
  }
});

test('a recording: the times are the recording’s, and it says when it is done', { skip: process.platform === 'win32' }, async () => {
  const { all, said, until } = subtitles();
  try {
    const sound = joined(hush(1), buzz(3), hush(2), buzz(2));
    const run = all.take({ op: 'file', id: 2, options: { model: bigModel, language: 'fr' }, from: 'pcm', duration: 8 });
    await all.take({ op: 'part', id: 2, data: base64(sound.subarray(0, 70_000)), last: false });
    await until((m) => m.op === 'next');
    await all.take({ op: 'part', id: 2, data: base64(sound.subarray(70_000)), last: true });
    await run;
    const read = said.filter((m) => m.op === 'read');
    assert.equal(read.length, 2);
    // Half a second into each piece, which began at 1 and at 6 seconds, less what is kept before it.
    for (const [i, from] of [1.5, 6.5].entries()) assert.ok(Math.abs(read[i].words![0].from - from) < 0.4, String(read[i].words![0].from));
    assert.equal(said.at(-1)!.op, 'done');
  } finally {
    all.stop();
  }
});

/** Recordings go to a folder of the test's own, with a program that is called FFmpeg but never runs. */
async function withTemp(run: (recordings: () => string[], temp: string) => Promise<void>) {
  const temp = fs.mkdtempSync(path.join(dir, 'temp-'));
  const before = { TMPDIR: process.env.TMPDIR, PATH: process.env.PATH };
  fs.writeFileSync(path.join(temp, 'ffmpeg'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  Object.assign(process.env, { TMPDIR: temp, PATH: `${temp}${path.delimiter}${before.PATH}` });
  try {
    await run(() => fs.readdirSync(temp).filter((name) => name.startsWith('flecha-subtitles-')), temp);
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('a recording is off the disk the moment the host stops', { skip: process.platform === 'win32' }, () =>
  withTemp(async (recordings) => {
    const { all, until } = subtitles();
    const run = all.take({ op: 'file', id: 3, options: { model: bigModel }, from: 'bytes' });
    await all.take({ op: 'part', id: 3, data: base64(buzz(1)), last: false });
    await until((m) => m.op === 'next');
    assert.equal(recordings().length, 1);
    all.stop();
    // Nothing awaited in between: the host exits right after.
    assert.deepEqual(recordings(), []);
    await run;
  }));

test('a recording that doesn’t end is given up, and deleted', { skip: process.platform === 'win32' }, () =>
  withTemp(async (recordings) => {
    const { all, said, until } = subtitles(fake, 40_000);
    try {
      const run = all.take({ op: 'file', id: 4, options: { model: bigModel }, from: 'bytes' });
      const part = { op: 'part', id: 4, data: base64(buzz(1)), last: false };
      await all.take(part);
      await until((m) => m.op === 'next');
      await all.take(part);
      await run;
      assert.equal(said.at(-1)!.problem, 'too-big');
      assert.deepEqual(recordings(), []);
    } finally {
      all.stop();
    }
  }));

test('only recordings of hosts that are gone are swept', { skip: process.platform === 'win32' }, () =>
  withTemp(async (_, temp) => {
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    const kept = [`flecha-subtitles-${process.pid}-abcdef`, 'flecha-subtitles-mine', `other-${pid}-abcdef`, 'elsewhere'];
    for (const name of [...kept, `flecha-subtitles-${pid}-abcdef`]) {
      fs.mkdirSync(path.join(temp, name));
      fs.writeFileSync(path.join(temp, name, 'recording'), '');
    }
    fs.symlinkSync(path.join(temp, 'elsewhere'), path.join(temp, `flecha-subtitles-${pid}-ghijkl`));
    host.sweepRecordings(temp);
    assert.deepEqual(fs.readdirSync(temp).sort(), [...kept, 'ffmpeg'].sort());
    assert.ok(fs.existsSync(path.join(temp, 'elsewhere', 'recording')));
  }));

test('what is missing is said', async () => {
  const { all, said } = subtitles('');
  await all.take({ op: 'live', id: 1, options: { model: bigModel } });
  await all.take({ op: 'live', id: 2, options: { model: path.join(dir, 'gone.bin') } });
  assert.deepEqual(said.map((m) => m.problem), ['no-engine', 'no-model']);
});
