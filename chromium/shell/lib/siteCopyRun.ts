/**
 * One copy of a site, from its first page to its last: which page next, what each one needs, how
 * fast, and when to stop. What needs a browser or the disk comes in as `tools` (siteCopy.ts), so
 * the tests run it whole against a small server.
 */
import PQueue from 'p-queue';
import type { HostMethods } from '../../native-host/protocol';
import { pageKey, type CapturedPage, type CopyEnd, type CopyFileResult, type CopyLink, type CopyRef, type CopyScope, type CopyTotals, type LeftOut } from '../../shared/siteCopy';
import { Frontier, robotsOf, sameSite } from './siteCopyScope';
import { isPlatform, retryAfter, wallOf, withCookies, type PageSigns } from './siteCopyWalls';

export interface CopyOptions {
  url: string;
  scope: CopyScope;
  maxPages: number;
  /** Videos, sounds and files over 10 MB, each up to `maxFileMB`. */
  big: boolean;
  maxFileMB: number;
  /** For all of it together: a page can name any number of files. */
  maxTotalMB: number;
}

/** What came of opening an address in the copy's tab. */
export type PageRead =
  | { kind: 'page'; page: CapturedPage; signs: PageSigns }
  /** Not a page: a file, stopped before it became a download. */
  | { kind: 'file' }
  /** It led to another site. */
  | { kind: 'away' }
  | { kind: 'failed' };

/** A file the open page already has. */
export interface LoadedFile {
  base64: string;
  type: string;
  landed: string;
}

type CopyMethods = Pick<HostMethods, Extract<keyof HostMethods, `copy${string}`>>;

export interface CopyTools {
  host: { [K in keyof CopyMethods]: (...args: Parameters<CopyMethods[K]>) => Promise<ReturnType<CopyMethods[K]>> };
  open(address: string, signal: AbortSignal): Promise<PageRead>;
  loaded(address: string): Promise<LoadedFile | undefined>;
  /** Never anything but the browser's own fetch: see fetchFile in siteCopy.ts. */
  fetch(address: string, init: { credentials: 'include' | 'omit'; redirect: 'follow' | 'manual'; signal: AbortSignal }): Promise<Response>;
  changed(progress: CopyProgress): void;
}

export interface CopyProgress extends CopyTotals {
  /** Pages the copy will have, as far as is known now. */
  expected: number;
}

export interface CopyResult extends CopyTotals {
  path: string;
  /** Why it ended early. */
  stopped?: string;
  leftOut: Map<string, LeftOut>;
}

/** Between two pages, for a site that asks for nothing in particular. */
const PAGE_PAUSE = 700;
/** Files at a time, and starts per second: about what a person browsing would cause. */
const FILES_AT_ONCE = 4;
const FILES_PER_SECOND = 10;
/** A site that wants more time than this, or asks again and again, is left in peace. */
const LONGEST_WAIT = 120_000;
const MOST_WAITS = 3;
const SMALL = 10 * 1024 * 1024;
const PIECE = 512 * 1024;

/** What the disk answered, in words. */
export const diskReason = (message: string) =>
  /ENOSPC/.test(message) ? 'the disk is full' : /EACCES|EPERM/.test(message) ? 'Flecha may not write in Downloads' : message;

/** Ends the copy where it is, with the reason to give. */
class Stop extends Error {}

export async function runCopy(options: CopyOptions, tools: CopyTools, signal: AbortSignal): Promise<CopyResult> {
  return new Run(options, tools, signal).all();
}

/** More about a file that is part of a stream. */
interface Piece {
  part?: boolean;
  bandwidth?: number;
  /** Bytes its video may still take, and what this one took of them. */
  room?(): number;
  took?(bytes: number): void;
}

class Run {
  private readonly queue = new PQueue({ concurrency: FILES_AT_ONCE, interval: 1000, intervalCap: FILES_PER_SECOND });
  /** Each file once, whichever pages use it. */
  private readonly files = new Map<string, Promise<CopyFileResult | undefined>>();
  private readonly pages = new Set<string>();
  private readonly leftOut = new Map<string, LeftOut>();
  /** Reasons the host hasn't been told yet. */
  private news: Array<{ url: string; why: LeftOut }> = [];
  private readonly unopened: string[] = [];
  private readonly resume = new Map<string, number>();
  private readonly waits = new Map<string, number>();
  private readonly totals: CopyProgress = { pages: 0, files: 0, bytes: 0, expected: 1 };
  /** The size of the pages themselves, which the totals leave out. */
  private written = 0;
  private frontier!: Frontier;
  private id = '';
  /** Ends what is still under way once the copy stops for a reason of its own. */
  private readonly over = new AbortController();
  private readonly signal: AbortSignal;

  constructor(
    private readonly options: CopyOptions,
    private readonly tools: CopyTools,
    private readonly asked: AbortSignal,
  ) {
    this.signal = AbortSignal.any([asked, this.over.signal]);
  }

  async all(): Promise<CopyResult> {
    const { url, scope, maxPages } = this.options;
    const { id, path } = await this.tools.host.copyStart({ url, scope });
    this.id = id;
    let stopped: string | undefined;
    this.frontier = new Frontier(url, scope, maxPages, { allows: () => true, delay: 0 });
    try {
      // One page is only a page someone is looking at; more than that is what robots.txt is about.
      const robots = scope === 'page' ? { allows: () => true, delay: 0 } : await this.robots();
      this.frontier = new Frontier(url, scope, maxPages, robots);
      for (let next = this.frontier.next(); next; next = this.frontier.next()) {
        if (this.totals.pages) await this.sleep(Math.max(PAGE_PAUSE, robots.delay * 1000));
        await this.page(next.url, next.depth);
      }
      if (!this.totals.pages) stopped = 'the page didn’t open';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      stopped = this.asked.aborted ? String(this.asked.reason) : diskReason(message);
    }
    this.queue.clear();
    this.over.abort(new Stop());
    await Promise.race([this.queue.onIdle(), new Promise((resolve) => setTimeout(resolve, 2000))]);
    const skipped = { ...this.frontier.skipped, limit: stopped ? 0 : this.frontier.waiting };
    const end: CopyEnd = { stopped, skipped, unopened: this.unopened, leftOut: this.news };
    const totals = await this.tools.host.copyFinish(id, end).catch(() => ({ ...this.totals, path }));
    return { ...totals, stopped, leftOut: this.leftOut };
  }

  private async robots() {
    const address = new URL('/robots.txt', this.options.url).href;
    const answer = await this.get(address).catch((err) => {
      if (err instanceof Stop || this.signal.aborted) throw err;
      return undefined;
    });
    // Half a megabyte is all of it that anyone has to read (RFC 9309).
    return robotsOf(address, answer?.status ?? 0, (await answer?.text().catch(() => ''))?.slice(0, 512 * 1024) ?? '');
  }

  // ---- pages --------------------------------------------------------------------

  private async page(address: string, depth: number): Promise<void> {
    const { host } = this.tools;
    const read = await this.open(address);
    if (read.kind !== 'page') {
      if (!depth && read.kind !== 'failed') throw new Stop(read.kind === 'file' ? 'it is a file, not a page' : 'it leads to another site');
      this.frontier.giveBack();
      if (read.kind === 'file') {
        await this.saveAll([{ url: address, kind: 'document' }]);
      } else if (read.kind === 'failed') this.unopened.push(address);
      return;
    }
    const { page, signs } = read;
    // The first page is what the person asked for, whatever its server calls it.
    if (depth && signs.status >= 400) {
      this.frontier.giveBack();
      this.unopened.push(address);
      return;
    }
    if (this.pages.has(pageKey(page.url))) {
      this.frontier.giveBack();
      return host.copyAlias(this.id, address, page.url);
    }
    this.pages.add(pageKey(page.url));
    this.frontier.saw(page.url);

    if (isPlatform(page.url)) this.leave(page.url, 'platform');
    this.written += weight(page);
    this.count(0, 0);
    const { key, refs, links, outside } = await host.copyPage(this.id, { page, addresses: [address, page.url] });
    const documents: CopyRef[] = this.frontier.add(links as CopyLink[], depth).map((url) => ({ url, kind: 'document' }));
    for (const url of outside) this.leave(url, isPlatform(url) ? 'platform' : 'failed');
    this.totals.pages++;
    this.changed();

    const slow = (ref: CopyRef) => ref.kind === 'media' || ref.kind === 'stream';
    await this.saveAll(refs.filter((ref) => !slow(ref)));
    // Something to open before the videos, which may take minutes.
    await this.write(key, false);
    await this.saveAll(refs.filter(slow));
    await this.saveAll(documents);
    await this.write(key, true);
  }

  private write(key: string, last: boolean) {
    const news = this.news;
    this.news = [];
    return this.tools.host.copyWritePage(this.id, key, last, news);
  }

  /** Opens a page, waiting as long as the site asks when it is busy; ends the copy at a wall. */
  private async open(address: string): Promise<PageRead> {
    const { host } = new URL(address);
    for (;;) {
      await this.rest(host);
      const read = await this.tools.open(address, this.signal);
      this.signal.throwIfAborted();
      if (read.kind !== 'page') return read;
      const wall = wallOf(read.signs);
      if (wall) throw new Stop(wall === 'captcha' ? 'the site wants to check that you are a person' : 'the site asks you to sign in');
      if (read.signs.status !== 429 && read.signs.status !== 503) {
        this.waits.delete(host);
        return read;
      }
      this.slowDown(host, retryAfter(read.signs.headers['retry-after']));
    }
  }

  // ---- files --------------------------------------------------------------------

  /** Why a file isn't to be fetched at all. */
  private unwanted({ url, kind }: CopyRef): LeftOut | undefined {
    if (kind !== 'media' && kind !== 'stream') return undefined;
    if (isPlatform(url)) return 'platform';
    return this.options.big ? undefined : 'turnedOff';
  }

  private leave(url: string, why: LeftOut) {
    if (this.leftOut.has(url)) return;
    this.leftOut.set(url, why);
    this.news.push({ url, why });
  }

  /** Saves files, then what they use in turn: a stylesheet's imports, fonts and pictures. */
  private async saveAll(refs: CopyRef[]): Promise<void> {
    for (let left = refs; left.length; ) {
      const results = await Promise.all(left.map((ref) => (ref.kind === 'stream' ? this.stream(ref) : this.save(ref))));
      this.signal.throwIfAborted();
      const next = new Map(results.flatMap((r) => r?.refs ?? []).map((ref) => [ref.url, ref]));
      left = [...next.values()].filter((ref) => !this.files.has(ref.url));
    }
  }

  private save(ref: CopyRef, more: Piece = {}): Promise<CopyFileResult | undefined> {
    const known = this.files.get(ref.url);
    if (known) return known;
    const saving = this.saveOnce(ref, more).catch((err) => {
      // A server that fails costs one file; the disk or the helper failing, or a stop, costs the copy.
      if (this.signal.aborted || err instanceof Stop || !(err instanceof Unreachable)) throw err;
      this.leave(ref.url, 'failed');
      return undefined;
    });
    // Whoever asked awaits it too; this keeps a stop from being reported a second time.
    saving.catch(() => undefined);
    this.files.set(ref.url, saving);
    return saving;
  }

  private async saveOnce(ref: CopyRef, { part, bandwidth, room, took }: Piece): Promise<CopyFileResult | undefined> {
    const { host } = this.tools;
    const why = this.unwanted(ref);
    if (why) return void this.leave(ref.url, why);
    const have = part || ref.kind === 'media' || ref.kind === 'stream' || ref.kind === 'document' ? undefined : await this.tools.loaded(ref.url);
    if (have) {
      const file = await host.copyFileStart(this.id, { ...ref, landed: have.landed, type: have.type });
      if (file === undefined) return void this.leave(ref.url, 'failed');
      for (let i = 0; i < have.base64.length; i += PIECE) await host.copyFileChunk(this.id, file, have.base64.slice(i, i + PIECE));
      this.count(1, have.base64.length * 0.75);
      return host.copyFileEnd(this.id, file, true);
    }
    return this.queue.add(async () => {
      const answer = await this.get(ref.url);
      const type = answer.headers.get('content-type') ?? '';
      const most = room?.() ?? (this.options.big ? this.options.maxFileMB * 1024 * 1024 : SMALL);
      const drop = async (reason: LeftOut): Promise<undefined> => {
        await answer.body?.cancel().catch(() => undefined);
        this.leave(ref.url, reason);
      };
      // A page in place of a file: "not found", or a sign-in page, answered as if all were well.
      if (!answer.ok || !answer.body || /^text\/html/i.test(type)) return drop('failed');
      if (Number(answer.headers.get('content-length') ?? 0) > most) return drop('tooBig');
      const file = await host.copyFileStart(this.id, { ...ref, landed: answer.url || ref.url, type, part, bandwidth });
      if (file === undefined) return drop('failed');
      let size = 0;
      let done = false;
      try {
        for await (const piece of pieces(answer.body)) {
          size += piece.length;
          if (size > most) break;
          await host.copyFileChunk(this.id, file, base64(piece));
          this.count(0, piece.length);
        }
        done = size <= most;
      } catch (err) {
        throw this.signal.aborted || err instanceof Stop ? err : new Unreachable();
      } finally {
        if (!done) {
          this.uncount(Math.min(size, most));
          await host.copyFileEnd(this.id, file, false).catch(() => undefined);
        }
      }
      if (!done) return drop('tooBig');
      took?.(size);
      if (!part && ref.kind !== 'stream') this.count(1, 0);
      return host.copyFileEnd(this.id, file, true);
    });
  }

  /** A video in pieces: its playlist, the best version's, then every piece, joined into one file. */
  private async stream(ref: CopyRef): Promise<undefined> {
    if (this.files.has(ref.url)) return;
    const leave = (why: LeftOut) => this.leave(ref.url, why) as undefined;
    const list = await this.save(ref);
    if (!list) return;
    // The version chosen and its sound have playlists of their own, unless this one had it all.
    const lists = list.refs.length ? await Promise.all(list.refs.map((next) => this.save(next, { bandwidth: list.bandwidth }))) : [list];
    if (lists.some((l) => !l)) return leave('failed');
    const refused = lists.find((l) => l!.refused)?.refused;
    if (refused) return leave(refused);
    const tracks = lists.flatMap((l) => l!.tracks ?? []);
    const most = this.options.maxFileMB * 1024 * 1024;
    // The first speaks for both: its speed is that of the pictures and the sound together.
    if ((lists[0]!.size ?? 0) > most) return leave('tooBig');
    let left = most;
    let whole = true;
    const pieces = new Set(tracks.flat());
    await Promise.all(
      [...pieces].map(async (url) => {
        const saved = whole && (await this.save({ url, kind: 'media' }, { part: true, room: () => (whole ? left : 0), took: (bytes) => (left -= bytes) }));
        if (!saved) whole = false;
      }),
    );
    this.signal.throwIfAborted();
    // One line for the video, not one for each of its pieces.
    const why = [...pieces].map((url) => this.leftOut.get(url)).find(Boolean);
    for (const url of pieces) this.leftOut.delete(url);
    this.news = this.news.filter(({ url }) => !pieces.has(url));
    if (!whole) return leave(why ?? 'failed');
    try {
      await this.tools.host.copyJoin(this.id, ref.url, tracks);
      this.count(1, 0);
    } catch {
      this.signal.throwIfAborted();
      leave('failed');
    }
  }

  private count(files: number, bytes: number) {
    this.totals.files += files;
    this.totals.bytes += Math.round(bytes);
    this.changed();
    const { maxTotalMB } = this.options;
    if (this.totals.bytes + this.written > maxTotalMB * 1024 * 1024) throw new Stop(`it reached ${maxTotalMB / 1024} GB, the most a copy may take`);
  }

  /** Takes back what a file that isn't kept had added. */
  private uncount(bytes: number) {
    this.totals.bytes -= bytes;
    this.changed();
  }

  private changed() {
    this.totals.expected = Math.max(this.totals.pages, this.frontier.expected);
    this.tools.changed({ ...this.totals });
  }

  // ---- manners ------------------------------------------------------------------

  private async get(address: string): Promise<Response> {
    const { host } = new URL(address);
    for (;;) {
      await this.rest(host);
      const answer = await this.ask(address).catch((err) => {
        throw this.signal.aborted ? err : new Unreachable();
      });
      if (answer.status !== 429 && answer.status !== 503) {
        this.waits.delete(host);
        return answer;
      }
      await answer.body?.cancel().catch(() => undefined);
      this.slowDown(host, retryAfter(answer.headers.get('retry-after')));
    }
  }

  /**
   * With cookies where they are due, but never through a redirect: the site chooses where that
   * leads, and could have another one act on the person's session there. It is asked again without.
   */
  private async ask(address: string): Promise<Response> {
    const { signal } = this;
    if (withCookies(address, this.options.url)) {
      const answer = await this.tools.fetch(address, { credentials: 'include', redirect: 'manual', signal });
      // The browser hides where a redirect leads, status and all.
      if (answer.type !== 'opaqueredirect' && !(answer.status >= 300 && answer.status < 400)) return answer;
      await answer.body?.cancel().catch(() => undefined);
    }
    return this.tools.fetch(address, { credentials: 'omit', redirect: 'follow', signal });
  }

  /** The server asked for time: nothing more goes to it until then. */
  private slowDown(host: string, asked: number | undefined) {
    const times = (this.waits.get(host) ?? 0) + 1;
    this.waits.set(host, times);
    const wait = asked ?? 5000 * 2 ** times;
    if (times > MOST_WAITS || wait > LONGEST_WAIT) {
      // The site itself: enough for today. Another server: do without its files.
      if (sameSite(`https://${host}/`, this.options.url)) throw new Stop('the site asked to slow down');
      throw new Unreachable();
    }
    this.resume.set(host, Math.max(this.resume.get(host) ?? 0, Date.now() + wait));
  }

  private async rest(host: string) {
    for (let left = 0; (left = (this.resume.get(host) ?? 0) - Date.now()) > 0; ) await this.sleep(left);
    this.signal.throwIfAborted();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(this.signal.reason);
      };
      const timer = setTimeout(() => {
        this.signal.removeEventListener('abort', stop);
        resolve();
      }, ms);
      if (this.signal.aborted) stop();
      else this.signal.addEventListener('abort', stop, { once: true });
    });
  }
}

const weight = (page: CapturedPage): number => Object.values(page.frames).reduce((sum, frame) => sum + weight(frame), page.html.length);

/** One file didn't come: the copy goes on without it. */
class Unreachable extends Error {}

/** A body in pieces of half a megabyte, so that a video isn't thousands of messages. */
async function* pieces(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let held: Uint8Array[] = [];
  let size = 0;
  const all = () => {
    const out = new Uint8Array(size);
    let at = 0;
    for (const part of held) out.set(part, at), (at += part.length);
    held = [];
    size = 0;
    return out;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) held.push(value), (size += value.length);
      if (size >= PIECE || (done && size)) yield all();
      if (done) return;
    }
  } finally {
    // Whoever reads may have had enough: the rest isn't downloaded.
    await reader.cancel().catch(() => undefined);
  }
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The playlists a page asked for, without those another one leads to. */
export function mainPlaylists(seen: Array<{ url: string; text: string }>): string[] {
  const inner = new Set<string>();
  for (const { url, text } of seen) {
    // DASH's lead to no other.
    if (/^\s*</.test(text)) continue;
    for (const line of text.split(/\r?\n/)) {
      const address = line.startsWith('#') ? /\bURI="([^"]+)"/.exec(line)?.[1] : line.trim();
      if (address) inner.add(new URL(address, url).href);
    }
  }
  return [...new Set(seen.map(({ url }) => url))].filter((url) => !inner.has(url));
}
