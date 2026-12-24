/**
 * Videos that come in pieces (HLS, DASH): which files a playlist needs, and one video file made of
 * them. Flecha doesn't play a playlist from the disk, but it plays its pieces joined. Pieces of
 * MP4 follow each other as they are; MPEG-TS and AAC ones, which no browser opens as a file, are
 * put in MP4 by mux.js; and where the sound comes apart, the two are woven into one file. Pictures
 * and sound stay the site's own: nothing is encoded again.
 *
 * m3u8-parser and mpd-parser read the playlists; they answer in the same shape.
 */
import fs from 'node:fs';
import { Parser } from 'm3u8-parser';
import { parse as parseMpd } from 'mpd-parser';
import muxjs from 'mux.js';
import type { Manifest, ManifestPlaylist } from 'm3u8-parser';
import type { CopyRef, LeftOut } from '../shared/siteCopy';

const { findBox, timescale, startTime } = muxjs.mp4.probe;

/** The copy takes the best version up to this height: beyond, it is a lot of bytes for little. */
const MAX_HEIGHT = 1080;
const PIECE = 1024 * 1024;

export interface Playlist {
  /** Playlists to read next: the best version's, and its sound's when that comes apart. */
  refs: CopyRef[];
  /** The pieces, in order: of the whole video, or of its pictures and of its sound. */
  tracks: string[][];
  /** Bits per second of the version chosen, for the playlists it leads to. */
  bandwidth: number;
  /** Likely size in bytes; 0 when nothing says. */
  size: number;
  refused?: LeftOut;
}

export function readPlaylist(text: string, base: string, bandwidth = 0): Playlist {
  const nothing: Playlist = { refs: [], tracks: [], bandwidth: 0, size: 0 };
  const dash = /^\s*</.test(text);
  // Any key at all, DRM or plain AES: the site means its pieces not to be kept.
  if (dash ? /<(\w+:)?ContentProtection\b/.test(text) : /^#EXT-X-(SESSION-)?KEY:(?!.*METHOD=NONE)/m.test(text)) return { ...nothing, refused: 'protected' };
  let manifest: Manifest;
  try {
    manifest = dash ? parseMpd(text, { manifestUri: base }) : parseM3u8(text);
  } catch {
    return { ...nothing, refused: 'failed' };
  }
  const full = (uri: string) => new URL(uri, base).href;

  if (!manifest.playlists?.length) {
    const track = pieces(manifest, full);
    return typeof track === 'string' ? { ...nothing, refused: track } : { ...nothing, tracks: [track.urls], size: Math.round((track.seconds * bandwidth) / 8) };
  }
  const speed = (p: ManifestPlaylist) => Number(p.attributes?.BANDWIDTH ?? 0);
  const fits = manifest.playlists.filter((p) => (p.attributes?.RESOLUTION?.height ?? 0) <= MAX_HEIGHT);
  const best = (fits.length ? fits : manifest.playlists).reduce((a, b) => (speed(b) > speed(a) ? b : a));
  const sounds = Object.values(manifest.mediaGroups?.AUDIO?.[best.attributes?.AUDIO ?? ''] ?? {});
  const sound = sounds.find((s) => s.default) ?? sounds[0];
  if (!dash) {
    const uris = [best.uri, ...(sound?.uri ? [sound.uri] : [])];
    return { ...nothing, refs: uris.map((uri) => ({ url: full(uri), kind: 'stream' })), bandwidth: speed(best) };
  }
  // DASH says it all in one document.
  const parts = [best, ...(sound?.playlists?.length ? [sound.playlists.reduce((a, b) => (speed(b) > speed(a) ? b : a))] : [])];
  const tracks: string[][] = [];
  let size = 0;
  for (const part of parts) {
    const track = pieces(part, full);
    if (typeof track === 'string') return { ...nothing, refused: track };
    tracks.push(track.urls);
    size += ((track.seconds || manifest.duration || 0) * speed(part)) / 8;
  }
  return { ...nothing, tracks, size: Math.round(size) };
}

function parseM3u8(text: string): Manifest {
  const parser = new Parser();
  parser.push(text);
  parser.end();
  return parser.manifest;
}

/** One track's files in order, each once: several pieces may be ranges of the same file. */
function pieces(list: ManifestPlaylist | Manifest, full: (uri: string) => string): { urls: string[]; seconds: number } | LeftOut {
  const segments = list.segments ?? [];
  // Without an end it is still being filmed, and its first pieces are gone already.
  if (segments.length && !list.endList) return 'live';
  if (!segments.length) return 'resolvedUri' in list && list.sidx ? { urls: [list.resolvedUri!], seconds: 0 } : 'failed';
  const address = (s: { uri: string; resolvedUri?: string }) => s.resolvedUri ?? full(s.uri);
  const head = segments[0].map;
  // Pieces of different films (advertising, say) don't make one file.
  if (segments.some((s) => s.discontinuity || (s.map && address(s.map)) !== (head && address(head)))) return 'failed';
  return { urls: [...new Set([...(head ? [address(head)] : []), ...segments.map(address)])], seconds: segments.reduce((sum, s) => sum + (s.duration ?? 0), 0) };
}

// ---- one file of many pieces --------------------------------------------------------

/** A stretch of film: its description, and its pictures or sound, in memory or still in a file. */
interface Fragment {
  /** Seconds into the film. */
  at: number;
  bytes: Uint8Array;
  rest?: { file: string; from: number; length: number };
}

/** Joins a stream's downloaded pieces, in order, into one MP4 at `out`. */
export async function joinPieces(tracks: string[][], out: string): Promise<void> {
  const file = await fs.promises.open(out, 'wx');
  try {
    if (tracks.length === 1 && (await isMp4(tracks[0][0]))) {
      for (const part of tracks[0]) await append(file, part, 0, (await fs.promises.stat(part)).size);
      return;
    }
    const mp4 = await Promise.all(tracks.map((parts) => isMp4(parts[0])));
    // Pictures and sound that come apart in MPEG-TS are on one clock, which keeps them together.
    const clock = tracks.length > 1 && !mp4.includes(true);
    const sources = tracks.map((parts, i) => (mp4[i] ? fragments(parts) : transmuxed(parts, clock)));
    const heads: Uint8Array[] = [];
    for (const source of sources) {
      const head = (await source.next()).value;
      if (!head) throw new Error('No video in the pieces');
      heads.push(head.bytes);
    }
    const scales = heads.map((head) => timescale(head) ?? {});
    // Read before the numbers in them change.
    await file.write(heads.length > 1 ? weaveHeads(heads[0], heads[1]) : heads[0]);
    const next = await Promise.all(sources.map((source) => source.next()));
    // That clock doesn't start at zero. Where the two are far apart it wasn't one after all: each counts from its own start.
    const begins = next.map((n) => (clock ? (n.value?.at ?? 0) : 0));
    if (Math.max(...begins) - Math.min(...begins) < 1) begins.fill(Math.min(...begins));
    for (;;) {
      let first = -1;
      next.forEach((n, i) => {
        if (!n.done && (first < 0 || n.value.at - begins[i] < next[first].value!.at - begins[first])) first = i;
      });
      if (first < 0) return;
      const { bytes, rest } = next[first].value!;
      if (begins[first]) moveBack(bytes, scales[first], begins[first]);
      if (heads.length > 1) for (const traf of findBox(bytes, ['moof', 'traf'])) setTrack(findBox(traf, ['tfhd'])[0], 4, first + 1);
      await file.write(bytes);
      if (rest) await append(file, rest.file, rest.from, rest.length);
      next[first] = await sources[first].next();
    }
  } finally {
    await file.close();
  }
}

/** A track's header first, then its fragments. */
async function* fragments(parts: string[]): AsyncGenerator<Fragment, undefined> {
  let scales: Record<number, number> = {};
  let type: Uint8Array = new Uint8Array();
  for (const part of parts) {
    for await (const box of boxesOf(part)) {
      if (box.type === 'ftyp') type = await read(part, box.from, box.length);
      else if (box.type === 'moov') {
        const head = concat([type, await read(part, box.from, box.length)]);
        scales = timescale(head) ?? {};
        yield { at: 0, bytes: head };
      } else if (box.type === 'moof') {
        const bytes = await read(part, box.from, box.length);
        yield { at: startTime(scales, bytes), bytes };
      } else if (box.type === 'mdat') yield { at: -1, bytes: new Uint8Array(), rest: { file: part, from: box.from, length: box.length } };
      // Indexes and messages between them would point at the wrong places.
    }
  }
}

/** The same from MPEG-TS or AAC, counting from its first picture or, with `clock`, as the stream does. */
async function* transmuxed(parts: string[], clock: boolean): AsyncGenerator<Fragment, undefined> {
  const muxer = new muxjs.mp4.Transmuxer({ remux: true, keepOriginalTimestamps: clock });
  let made: Array<{ initSegment: Uint8Array; data: Uint8Array }> = [];
  muxer.on('data', (piece) => made.push(piece));
  let scales: Record<number, number> | undefined;
  for (const part of parts) {
    muxer.push(new Uint8Array(await fs.promises.readFile(part)));
    muxer.flush();
    for (const { initSegment, data } of made) {
      if (!scales) {
        scales = timescale(initSegment) ?? {};
        yield { at: 0, bytes: initSegment };
      }
      yield { at: startTime(scales, data), bytes: data };
    }
    made = [];
  }
}

/** Puts a fragment that many seconds earlier. */
function moveBack(bytes: Uint8Array, scales: Record<number, number>, seconds: number) {
  for (const traf of findBox(bytes, ['moof', 'traf'])) {
    const track = view(findBox(traf, ['tfhd'])[0]).getUint32(4);
    const time = findBox(traf, ['tfdt'])[0];
    const back = Math.round(seconds * scales[track]);
    // The second version of this box has room for longer times.
    if (time[0] === 1) view(time).setBigUint64(4, view(time).getBigUint64(4) - BigInt(back));
    else view(time).setUint32(4, view(time).getUint32(4) - back);
  }
}

/** One header for a file with the pictures of one and the sound of the other, as tracks 1 and 2. */
function weaveHeads(pictures: Uint8Array, sound: Uint8Array): Uint8Array {
  const type = boxesIn(pictures).find((b) => b.type === 'ftyp');
  const [a, b] = [pictures, sound].map((head) => boxesIn(findBox(head, ['moov'])[0]));
  const of = (list: typeof a, name: string) => list.filter((box) => box.type === name).map((box) => box.bytes);
  const traks = [...of(a, 'trak'), ...of(b, 'trak')];
  const mvhd = of(a, 'mvhd')[0];
  const defaults = [a, b].map((list) => findBox(concat(of(list, 'mvex')), ['mvex', 'trex'])[0]);
  if (traks.length !== 2 || !mvhd || defaults.some((d) => !d)) throw new Error('Not one track of each');
  traks.forEach((trak, i) => {
    const header = findBox(trak, ['trak', 'tkhd'])[0];
    // Longer dates before the number in the second version of this box.
    setTrack(header, header[0] === 1 ? 20 : 12, i + 1);
    setTrack(defaults[i], 4, i + 1);
  });
  setTrack(mvhd, mvhd.length - 4, 3);
  return concat([...(type ? [type.bytes] : []), box('moov', [mvhd, ...traks, box('mvex', defaults.map((d) => box('trex', [d])))])]);
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const setTrack = (bytes: Uint8Array, at: number, number: number) => view(bytes).setUint32(at, number);
const concat = (parts: Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));

function box(type: string, inside: Uint8Array[]): Uint8Array {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + inside.reduce((sum, b) => sum + b.length, 0), 0);
  head.write(type, 4, 'latin1');
  return concat([head, ...inside]);
}

function boxesIn(bytes: Uint8Array): Array<{ type: string; bytes: Uint8Array }> {
  const list = [];
  for (let at = 0; at + 8 <= bytes.length; ) {
    const size = view(bytes).getUint32(at);
    if (size < 8 || at + size > bytes.length) break;
    list.push({ type: Buffer.from(bytes.subarray(at + 4, at + 8)).toString('latin1'), bytes: bytes.subarray(at, at + size) });
    at += size;
  }
  return list;
}

/** A file's outermost boxes, without reading what is in them: a video may be larger than memory. */
async function* boxesOf(part: string): AsyncGenerator<{ type: string; from: number; length: number }> {
  const { size } = await fs.promises.stat(part);
  for (let from = 0; from + 8 <= size; ) {
    const head = Buffer.from(await read(part, from, Math.min(16, size - from)));
    let length = head.readUInt32BE(0);
    if (length === 1) length = Number(head.readBigUInt64BE(8));
    else if (length === 0) length = size - from;
    if (length < 8) throw new Error('Not a video');
    yield { type: head.toString('latin1', 4, 8), from, length: Math.min(length, size - from) };
    from += length;
  }
}

async function isMp4(part: string): Promise<boolean> {
  return /^(ftyp|styp|moov|moof|sidx|emsg|prft|free)$/.test(Buffer.from(await read(part, 4, 4)).toString('latin1'));
}

async function read(part: string, from: number, length: number): Promise<Uint8Array> {
  const file = await fs.promises.open(part, 'r');
  try {
    const bytes = new Uint8Array(length);
    const { bytesRead } = await file.read(bytes, 0, length, from);
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function append(out: fs.promises.FileHandle, part: string, from: number, length: number): Promise<void> {
  for (let done = 0; done < length; done += PIECE) await out.write(await read(part, from + done, Math.min(PIECE, length - done)));
}
