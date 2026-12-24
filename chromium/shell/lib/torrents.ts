/**
 * What a magnet link or a .torrent file says about itself: the name to ask about, and the
 * hashes its torrent goes by in an app. Nothing here downloads anything.
 *
 * All of it was written by whoever made the link or the file, so it is only ever shown as text,
 * and read without trusting its numbers.
 */
import magnetUri from 'magnet-uri';

export interface Torrent {
  /** Empty when a magnet link has none: an app learns it from other people. */
  name: string;
  /** Lowercase hex, 40 characters: the v1 hash, then the v2 one cut to the length apps show it in (BEP 52). */
  hashes: string[];
  /** In bytes; magnet links rarely say. */
  size?: number;
  /** A .torrent file's torrent as a magnet link, which is what a debrid service takes (debrid.ts). */
  magnet?: string;
}

/** Bigger than any real .torrent file, which lists hashes and not the files themselves. */
export const MAX_TORRENT_FILE = 20 * 1024 * 1024;

/** One line of text without what could hide or reverse part of it (control characters, direction marks). */
export function plainText(value: unknown, max = 200): string {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/[\p{Cc}\u200b\u2028\u2029\ufeff]+/gu, ' ')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const hashesOf = (v1?: string, v2?: string) => [v1, v2?.slice(0, 40)].filter((hash): hash is string => !!hash && /^[0-9a-f]{40}$/.test(hash));

/** A magnet link's torrent; undefined when it isn't one for BitTorrent. */
export function readMagnet(link: string): Torrent | undefined {
  const [, query] = /^magnet:\?(\S+)$/i.exec(link.trim()) ?? [];
  // Only the hashes and the name: magnet-uri writes out a range of files (so=0-4000000000) number by number.
  const params = (query ?? '').split('&').filter((p) => /^(xt|dn)=/.test(p));
  try {
    // Some sites escape the colons of urn:btih:.
    const magnet = magnetUri(`magnet:?${params.map((p) => (p.startsWith('xt=') ? decodeURIComponent(p) : p)).join('&')}`);
    const hashes = hashesOf(magnet.infoHash, magnet.infoHashV2);
    return hashes.length ? { name: plainText([magnet.name].flat()[0]), hashes } : undefined;
  } catch {
    // A half-written escape (%E0%A4) throws.
    return undefined;
  }
}

type Bencoded = number | Uint8Array<ArrayBuffer> | Bencoded[] | Map<string, Bencoded>;

/**
 * Bencoding, a .torrent file's format (BEP 3): i42e, 4:spam, l…e, d…e. Read here because the
 * usual module (bencode) never returns from a string of negative length; this one stops at the
 * first thing that is wrong. `info` is where the part the hashes are made from lies.
 */
function decode(bytes: Uint8Array<ArrayBuffer>) {
  let at = 0;
  let info: Uint8Array<ArrayBuffer> | undefined;
  const number = (end: number) => {
    const stop = bytes.indexOf(end, at);
    const digits = stop < 0 || stop - at > 20 ? '' : String.fromCharCode(...bytes.subarray(at, stop));
    if (!(end === 0x3a ? /^\d+$/ : /^-?\d+$/).test(digits)) throw new Error('Not a number');
    at = stop + 1;
    return Number(digits);
  };
  const string = () => {
    const length = number(0x3a);
    if (at + length > bytes.length) throw new Error('Cut short');
    return bytes.subarray(at, (at += length));
  };
  const value = (depth = 0): Bencoded => {
    if (depth > 100) throw new Error('Too deep');
    const type = bytes[at];
    if (type === 0x69 /* i */) return at++, number(0x65);
    if (type !== 0x6c /* l */ && type !== 0x64 /* d */) return string();
    at++;
    const list: Bencoded[] = [];
    const dictionary = new Map<string, Bencoded>();
    while (bytes[at] !== 0x65 /* e */) {
      if (type === 0x6c) {
        list.push(value(depth + 1));
        continue;
      }
      const key = new TextDecoder().decode(string());
      const start = at;
      dictionary.set(key, value(depth + 1));
      if (!depth && key === 'info') info = bytes.subarray(start, at);
    }
    at++;
    return type === 0x6c ? list : dictionary;
  };
  const root = value();
  return { root, info };
}

const field = (from: Bencoded | undefined, key: string) => (from instanceof Map ? from.get(key) : undefined);
const sizeOf = (file: Bencoded | undefined) => Math.max(0, Number(field(file, 'length')) || 0);
/** The sizes in a v2 torrent's file tree, where a file is a folder entry with an empty name. */
const treeSize = (tree: Bencoded | undefined): number =>
  tree instanceof Map ? [...tree].reduce((sum, [name, node]) => sum + (name === '' ? sizeOf(node) : treeSize(node)), 0) : 0;

/** Not for a private torrent, which is only shared through its own tracker, nor for one that has a v2 hash alone, which the services don't know. */
function asMagnet(root: Bencoded, name: string, v1?: string) {
  if (!v1 || field(field(root, 'info'), 'private') === 1) return undefined;
  const lists = [field(root, 'announce'), field(root, 'announce-list')].flat(3).filter((t) => t instanceof Uint8Array);
  const trackers = [...new Set(lists.map((t) => new TextDecoder().decode(t)))].filter((t) => /^(https?|udp|wss?):\/\//i.test(t)).slice(0, 20);
  return `magnet:?xt=urn:btih:${v1}&${new URLSearchParams([['dn', name], ...trackers.map((t) => ['tr', t])])}`;
}

const digest = async (algorithm: 'SHA-1' | 'SHA-256', bytes: Uint8Array<ArrayBuffer>) =>
  [...new Uint8Array(await crypto.subtle.digest(algorithm, bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A .torrent file's torrent; undefined when the bytes aren't one (a sign-in page saved under that name, say). */
export async function readTorrentFile(bytes: Uint8Array<ArrayBuffer>): Promise<Torrent | undefined> {
  if (bytes.length > MAX_TORRENT_FILE) return undefined;
  try {
    const { root, info: raw } = decode(bytes);
    const info = field(root, 'info');
    const title = field(info, 'name.utf-8') ?? field(info, 'name');
    const name = title instanceof Uint8Array ? plainText(new TextDecoder().decode(title)) : '';
    if (!raw || !name) return undefined;
    const v1 = field(info, 'pieces') ? await digest('SHA-1', raw) : undefined;
    const v2 = field(info, 'meta version') === 2 ? await digest('SHA-256', raw) : undefined;
    const files = field(info, 'files');
    const size = Array.isArray(files) ? files.reduce((sum: number, file) => sum + sizeOf(file), 0) : sizeOf(info) || treeSize(field(info, 'file tree'));
    const hashes = hashesOf(v1, v2);
    return hashes.length ? { name, hashes, size: size || undefined, magnet: asMagnet(root, name, v1) } : undefined;
  } catch {
    return undefined;
  }
}
