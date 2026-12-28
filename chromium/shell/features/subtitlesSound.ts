/**
 * Sound for the subtitles, for the two places that can get at it: the page's own content script
 * (subtitlesPage.ts), and the offscreen page (subtitlesOffscreen.ts) for a player that gives its sound
 * to nobody.
 */
import { MOST_RECORDED, encodeBytes, encodeSamples } from '../../shared/subtitles';
import { readUpTo } from '../lib/readUpTo';
import { Resampler, mono, to16Bit } from '../lib/resample';

/** Chromium has it in pages; TypeScript's types don't have it at all. */
declare class MediaStreamTrackProcessor {
  constructor(options: { track: MediaStreamTrack });
  readable: ReadableStream<AudioData>;
}

/** Sound goes to the background a fifth of a second at a time. */
const CHUNK = 3200;
/** A recording's bytes go half a megabyte at a time, each after the last one was used. */
const PART = 512 * 1024;
/** What the browser decodes by itself it holds in memory, all at once. */
const MOST_DECODED = 400 * 1024 * 1024;

/** 16 kHz mono from a track, until `stop` or its end. `at`: Date.now() when its first sample was played. */
export function listenTo(track: MediaStreamTrack, heard: (pcm: string, at: number, peak: number) => void, ended: () => void): () => void {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  let resampler: Resampler | undefined;
  let rate = 0;
  let stopped = false;
  let buffer = new Float32Array(CHUNK);
  let filled = 0;
  void (async () => {
    for (;;) {
      const { value: data, done } = await reader.read();
      if (done || stopped) return data?.close();
      const channels: Float32Array[] = [];
      for (let planeIndex = 0; planeIndex < data.numberOfChannels; planeIndex++) {
        const plane = new Float32Array(data.numberOfFrames);
        data.copyTo(plane, { planeIndex, format: 'f32-planar' });
        channels.push(plane);
      }
      if (data.sampleRate !== rate) resampler = new Resampler((rate = data.sampleRate));
      data.close();
      const samples = resampler!.push(mono(channels));
      for (let i = 0; i < samples.length; ) {
        const take = Math.min(CHUNK - filled, samples.length - i);
        buffer.set(samples.subarray(i, i + take), filled);
        filled += take;
        i += take;
        if (filled < CHUNK) continue;
        const later = samples.length - i;
        heard(encodeSamples(to16Bit(buffer)), Date.now() - ((CHUNK + later) / 16_000) * 1000, buffer.reduce((peak, s) => Math.max(peak, Math.abs(s)), 0));
        buffer = new Float32Array(CHUNK);
        filled = 0;
      }
    }
  })()
    .catch(() => undefined)
    .finally(() => !stopped && ended());
  return () => {
    stopped = true;
    void reader.cancel().catch(() => undefined);
    track.stop();
  };
}

/** Why a recording couldn't be read. `blocked`: the page may not read it. */
export class Unread extends Error {
  why: 'blocked' | 'streamed' | 'too-big' | 'no-sound';
  constructor(why: Unread['why']) {
    super(why);
    this.why = why;
  }
}

/**
 * Reads what a player plays, through the browser: with its cookies, its proxy and its cache. Only in
 * the page's content script, which may read what the page itself may and no more, wherever the
 * address redirects to. The browser decodes it, in its sandbox (`pcm`), or the file goes to FFmpeg as
 * it is (`bytes`).
 */
export async function readRecording(url: string, as: 'bytes' | 'pcm', send: (data: string, last: boolean) => Promise<void>, signal: AbortSignal) {
  let answer: Response;
  try {
    answer = await fetch(url, { credentials: 'include', signal });
  } catch (err) {
    if (signal.aborted) throw err;
    // A blob: address that can't be read is a player's own stream, handed over piece by piece.
    throw new Unread(url.startsWith('blob:') ? 'streamed' : 'blocked');
  }
  if (!answer.ok || !answer.body) throw new Unread('blocked');
  // A playlist, which names the pieces of a stream.
  if (/mpegurl|dash\+xml/i.test(answer.headers.get('content-type') ?? '')) throw new Unread('streamed');
  if (as === 'pcm') {
    if (Number(answer.headers.get('content-length')) > MOST_DECODED) throw new Unread('too-big');
    const file = await readUpTo(answer.body, MOST_DECODED);
    if (!file) throw new Unread('too-big');
    const sound = await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(file.buffer).catch(() => {
      throw new Unread('no-sound');
    });
    const samples = to16Bit(mono(Array.from({ length: sound.numberOfChannels }, (_, i) => sound.getChannelData(i))));
    const step = PART / 2;
    for (let i = 0; i < samples.length || !i; i += step) {
      signal.throwIfAborted();
      await send(encodeSamples(samples.subarray(i, i + step)), i + step >= samples.length);
    }
    return;
  }
  if (Number(answer.headers.get('content-length')) > MOST_RECORDED) throw new Unread('too-big');
  const reader = answer.body.getReader();
  let part = new Uint8Array(PART);
  let filled = 0;
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    signal.throwIfAborted();
    if (done) break;
    size += value.length;
    if (size > MOST_RECORDED) {
      void reader.cancel().catch(() => undefined);
      throw new Unread('too-big');
    }
    for (let i = 0; i < value.length; ) {
      const take = Math.min(PART - filled, value.length - i);
      part.set(value.subarray(i, i + take), filled);
      filled += take;
      i += take;
      if (filled < PART) continue;
      await send(encodeBytes(part), false);
      part = new Uint8Array(PART);
      filled = 0;
    }
  }
  await send(encodeBytes(part.subarray(0, filled)), true);
}
