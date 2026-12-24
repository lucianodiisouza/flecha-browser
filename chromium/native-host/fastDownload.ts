/**
 * One download through several connections at once. macOS's own curl does the fetching, one
 * process per connection: `--interface` binds it to that connection's address, and macOS then
 * sends it out that way whatever the default route is (measured with `netstat -I <device> -b`).
 * This side hands out the pieces, checks every answer, and writes the file.
 *
 * Chromium has begun the same download and keeps it, paused, until this one has worked: so
 * anything unexpected here simply ends it, and Chromium goes on as if nothing had happened.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import filenamify from 'filenamify';
import { FAST_MIN_SIZE, isSwitchedOn, type ConnectionChoices, type FastDownloadJob, type FastDownloadUpdate, type Validator } from '../shared/fastDownloads';
import { goesDirect, isPublic, lookUp, readNetwork, type Connection, type Network } from './connections';
import { Pieces, type Piece } from './pieces';

const CURL = '/usr/bin/curl';
const REPORT_EVERY = 500;
/** How often it is checked that no VPN came up, and which connections are still there. */
const LOOK_EVERY = 2_000;
/** By then two connections have answered, or Chromium does it alone. */
const START_WITHIN = 15_000;
const MAX_FAILURES = 3;
const MAX_HEAD = 256 * 1024;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- what curl is told, and what it answers ----------------------------------------------

/** A value in curl's config file. What can't be on one line isn't escaped but refused: nothing Chromium sent has any. */
function quoted(value: string) {
  if (/[\0-\x1f\x7f]/.test(value)) throw new Error('A value with control characters');
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

/**
 * curl's config, which it reads from stdin: its arguments are there for every program to see.
 * No `location`: a redirect is an answer like any other that isn't the file.
 */
export function curlConfig(job: Pick<FastDownloadJob, 'url' | 'headers' | 'validator'>, device: string, addresses: string[], start: number, end: number): string {
  const { protocol, hostname, port } = new URL(job.url);
  const scheme = protocol.slice(0, -1);
  const header = (name: string, value: string) => `header = ${quoted(`${name}: ${value}`)}`;
  return [
    `url = ${quoted(job.url)}`,
    'globoff',
    `proto = "=${scheme}"`,
    `interface = "if!${device}"`,
    'noproxy = "*"',
    // The addresses that were checked, rather than what the name says a moment later.
    ...(net.isIP(hostname.replace(/^\[|\]$/g, '')) ? [] : [`resolve = "${hostname}:${port || (scheme === 'https' ? 443 : 80)}:${addresses.map((a) => (net.isIPv6(a) ? `[${a}]` : a)).join(',')}"`]),
    `range = "${start}-${end - 1}"`,
    header('If-Range', job.validator.etag ?? job.validator.lastModified ?? ''),
    header('Accept-Encoding', 'identity'),
    ...job.headers.map(([name, value]) => header(name, value)),
    'include',
    'silent',
    'connect-timeout = 10',
    // Under 1 KB/s for 15 seconds: as good as unplugged.
    'speed-limit = 1024',
    'speed-time = 15',
    '',
  ].join('\n');
}

export interface Head {
  status: number;
  headers: Map<string, string>;
}

/** The answer's head and the first bytes of its body, once all of the head is there. */
export function readHead(data: Buffer): { head: Head; rest: Buffer } | undefined {
  const end = data.indexOf('\r\n\r\n');
  if (end < 0) return undefined;
  const [first, ...lines] = data.toString('latin1', 0, end).split('\r\n');
  const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(first)?.[1] ?? 0);
  const rest = data.subarray(end + 4);
  // 1xx: the real one follows.
  if (status >= 100 && status < 200) return readHead(rest);
  const headers = new Map(lines.map((line) => [line.slice(0, line.indexOf(':')).trim().toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]));
  return { head: { status, headers }, rest };
}

/** 'other': not this part of this very file. 'refused': an error, which may pass. */
export function judge({ status, headers }: Head, { validator, total }: { validator: Validator; total: number }, start: number, end: number): 'ok' | 'other' | 'refused' {
  if (status !== 206) return status < 400 || status === 412 || status === 416 ? 'other' : 'refused';
  const same = validator.etag ? headers.get('etag') === validator.etag : !!validator.lastModified && headers.get('last-modified') === validator.lastModified;
  const plain = (headers.get('content-encoding') ?? 'identity') === 'identity';
  return same && plain && headers.get('content-range') === `bytes ${start}-${end - 1}/${total}` ? 'ok' : 'other';
}

// ---- the file ----------------------------------------------------------------------------

/** The folder is Chromium's choice (or the person's, in its dialog); the name can't lead out of it. */
export function safePath(wanted: string): string {
  if (!path.isAbsolute(wanted) || path.join(path.dirname(wanted), path.basename(wanted)) !== wanted) throw new Error('Not a plain path');
  const name = filenamify(path.basename(wanted), { replacement: '_', maxLength: 255 }).replace(/^\.+/, '');
  if (!name) throw new Error('No file name');
  return path.join(path.dirname(wanted), name);
}

/** "name (1).ext", as Chromium does it. */
export function numbered(file: string, n: number) {
  if (!n) return file;
  const { dir, name, ext } = path.parse(file);
  const tar = /\.tar$/i.exec(name)?.[0] ?? '';
  return path.join(dir, `${name.slice(0, name.length - tar.length)} (${n})${tar}${ext}`);
}

/** Gives the finished file its name, or the first one nobody has. All in one go, so that quitting can't come in between. */
function place(partial: string, wanted: string): string {
  for (let n = 0; ; n++) {
    const file = numbered(wanted, n);
    try {
      // Taken by an empty file first: renaming alone would replace what is there.
      fs.closeSync(fs.openSync(file, 'wx'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST' && n < 1000) continue;
      throw err;
    }
    try {
      fs.renameSync(partial, file);
      return file;
    } catch (err) {
      fs.rmSync(file, { force: true });
      throw err;
    }
  }
}

/** Has Gatekeeper look at what is in the file before it opens, as for any browser's download. */
const quarantine = (file: string) =>
  new Promise<void>((resolve, reject) => {
    const value = `0081;${Math.floor(Date.now() / 1000).toString(16)};Flecha;${randomUUID().toUpperCase()}`;
    execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', value, file], { timeout: 10_000 }, (err) => (err ? reject(new Error('The file couldn’t be quarantined')) : resolve()));
  });

// ---- the download ------------------------------------------------------------------------

interface Lane {
  connection: Connection;
  addresses: string[];
  /** Has given a piece of the right file. */
  proven: boolean;
  failures: number;
  received: number;
  /** Bytes a second, lately. */
  speed: number;
  piece?: Piece;
  curl?: ChildProcess;
  /** No longer asked: unplugged, switched off, or useless. */
  out: boolean;
}

/** What the tests stand in for. */
export interface Surroundings {
  read(): Promise<Network>;
  direct(address: string, connections: Connection[]): Promise<boolean>;
  allowed(address: string): boolean;
  lookUp(host: string): Promise<string[]>;
}

export class FastDownload {
  private lanes = new Map<string, Lane>();
  private pieces: Pieces;
  private received = 0;
  private partial?: string;
  private handle?: fs.promises.FileHandle;
  private lookedUp?: Promise<string[]>;
  private running = false;
  private over = false;
  private end!: { resolve(): void; reject(err: Error): void };
  private ended = new Promise<void>((resolve, reject) => (this.end = { resolve, reject }));
  private adopted!: () => void;
  private adoption = new Promise<void>((resolve) => (this.adopted = resolve));

  constructor(
    private job: FastDownloadJob,
    private report: (update: FastDownloadUpdate) => void,
    private around: Surroundings = { read: readNetwork, direct: goesDirect, allowed: isPublic, lookUp },
  ) {
    this.pieces = new Pieces(job.total);
    // stop() may come before anyone waits for the end.
    this.ended.catch(() => undefined);
  }

  /** Reports how it goes until it is done or has failed; never throws. */
  async run(): Promise<void> {
    const timers: Array<ReturnType<typeof setInterval>> = [];
    try {
      const { protocol, username } = new URL(this.job.url);
      if ((protocol !== 'https:' && protocol !== 'http:') || username) throw new Error('Not a plain web address');
      if (!(this.job.total >= FAST_MIN_SIZE)) throw new Error('Too small');
      if (!this.job.validator.etag && !this.job.validator.lastModified) throw new Error('Nothing to tell the file by');
      const wanted = safePath(this.job.path);

      const lanes = await this.look();
      if (lanes.length < 2) throw new Error('Fewer than two connections');
      // "wx": never a file that is there already.
      const partial = `${wanted}.${randomUUID().slice(0, 4)}.crdownload`;
      const handle = (this.handle = await fs.promises.open(partial, 'wx'));
      this.partial = partial;
      await quarantine(partial);

      for (const lane of lanes) void this.work(lane);
      timers.push(setInterval(() => this.tick(), REPORT_EVERY));
      timers.push(setTimeout(() => this.running || this.stop('Only one connection gets this file'), START_WITHIN));
      void this.watch();
      await this.ended;
      // So quick that the others hadn't answered yet.
      if (!this.running) this.begin();

      // Only now, so that there is never both this file and Chromium's.
      await Promise.race([this.adoption, sleep(START_WITHIN).then(() => Promise.reject(new Error('Chromium’s own download wasn’t paused')))]);
      if ((await handle.stat()).size !== this.job.total) throw new Error('The size is wrong');
      await handle.close();
      if (this.over) throw new Error('Stopped');
      const file = place(partial, wanted);
      this.partial = undefined;
      this.report({ state: 'done', path: file });
    } catch (err) {
      this.stopNow();
      this.report({ state: 'failed', reason: err instanceof Error ? err.message : String(err) });
    } finally {
      this.over = true;
      timers.forEach(clearInterval);
      await this.handle?.close().catch(() => undefined);
    }
  }

  /** The shell has paused Chromium's own download: this file may have its name once it is there. */
  adopt() {
    this.adopted();
  }

  stop(reason: string) {
    this.over = true;
    for (const lane of this.lanes.values()) lane.curl?.kill('SIGKILL');
    this.end.reject(new Error(reason));
  }

  /** Leaves nothing behind, at once: Flecha may be quitting. */
  stopNow() {
    this.stop('Stopped');
    if (this.partial) fs.rmSync(this.partial, { force: true });
    this.partial = undefined;
  }

  choose(choices: ConnectionChoices) {
    this.job.choices = choices;
  }

  // ---- connections ---------------------------------------------------------------------

  /** Takes in what is plugged in now, and returns what is new. Rejects as soon as a VPN or a proxy may be on. */
  private async look(): Promise<Lane[]> {
    const { connections, inTheWay } = await this.around.read();
    if (inTheWay) throw new Error(inTheWay === 'vpn' ? 'A VPN is on' : 'A proxy is on');
    const usable = connections.filter((c) => c.active && isSwitchedOn(c, this.job.choices));
    for (const [key, lane] of this.lanes) {
      if (usable.some((c) => c.key === key)) continue;
      lane.out = true;
      lane.curl?.kill('SIGKILL');
      this.lanes.delete(key);
    }
    const added: Lane[] = [];
    for (const connection of usable.filter((c) => !this.lanes.has(c.key))) {
      const addresses = await this.addressesFor(connection);
      const lane: Lane = { connection, addresses, proven: false, failures: 0, received: 0, speed: 0, out: !addresses.length };
      this.lanes.set(connection.key, lane);
      if (!lane.out) added.push(lane);
    }
    for (const address of new Set([...this.lanes.values()].flatMap((l) => l.addresses))) {
      if (!(await this.around.direct(address, connections))) throw new Error('A VPN is on for this site');
    }
    return added;
  }

  /**
   * The server's addresses this connection can reach: the one Chromium found, or, for a
   * connection that only has the other kind of address, what this Mac's DNS says, if it may be asked.
   */
  private async addressesFor({ v4, v6 }: Connection): Promise<string[]> {
    const host = new URL(this.job.url).hostname.replace(/^\[|\]$/g, '');
    const reachable = (list: string[]) => list.filter((a) => this.around.allowed(a) && (net.isIPv6(a) ? v6 : net.isIPv4(a) && v4));
    const known = net.isIP(host) ? host : this.job.address;
    // One in a private network is another machine, or none, at the end of another connection.
    if (known && !this.around.allowed(known)) return [];
    const first = reachable(known ? [known] : []);
    if (first.length || net.isIP(host)) return first;
    this.lookedUp ??= this.around.lookUp(host);
    return reachable(await this.lookedUp).slice(0, 4);
  }

  private async watch() {
    for (await sleep(LOOK_EVERY); !this.over; await sleep(LOOK_EVERY)) {
      try {
        for (const lane of await this.look()) void this.work(lane);
        this.checkLanes();
      } catch (err) {
        this.stop(err instanceof Error ? err.message : String(err));
      }
    }
  }

  private checkLanes() {
    const left = [...this.lanes.values()].filter((l) => !l.out).length;
    if (left < (this.running ? 1 : 2)) this.stop(this.running ? 'No connection is left' : 'Only one connection gets this file');
  }

  // ---- pieces --------------------------------------------------------------------------

  /** One connection, taking pieces for as long as there are any. */
  private async work(lane: Lane) {
    const speedOf = (piece: Piece) => [...this.lanes.values()].find((l) => l.piece === piece)?.speed ?? 0;
    while (!this.over && !lane.out) {
      const piece = this.pieces.take(lane.speed, speedOf);
      if (!piece) {
        await sleep(200);
        continue;
      }
      lane.piece = piece;
      const result = await this.fetch(lane, piece).catch((err: Error) => this.stop((err as NodeJS.ErrnoException).code ?? err.message));
      lane.piece = undefined;
      this.pieces.giveBack(piece);
      if (this.over || lane.out) return;
      if (result === 'ok') {
        lane.failures = 0;
      } else if (result === 'other') {
        // It gave the right file before: the file has changed, and the pieces don't fit any more.
        if (lane.proven) return this.stop('The file changed on the server');
        lane.out = true;
        this.checkLanes();
      } else if (++lane.failures >= MAX_FAILURES) {
        lane.out = true;
        this.checkLanes();
      } else {
        await sleep(1000 * lane.failures);
      }
    }
  }

  private async fetch(lane: Lane, piece: Piece): Promise<'ok' | 'other' | 'refused'> {
    const { at: start, end } = piece;
    const curl = spawn(CURL, ['-q', '--config', '-'], { stdio: ['pipe', 'pipe', 'ignore'], env: {} });
    lane.curl = curl;
    // Killed, or never started: its output just ends.
    curl.on('error', () => undefined);
    curl.stdin.on('error', () => undefined);
    curl.stdin.end(curlConfig(this.job, lane.connection.device, lane.addresses, start, end));
    let head: Head | undefined;
    let early = Buffer.alloc(0);
    try {
      for await (const data of curl.stdout as AsyncIterable<Buffer>) {
        if (this.over || lane.out) return 'refused';
        let bytes = data;
        if (!head) {
          early = Buffer.concat([early, data]);
          const found = readHead(early);
          if (!found && early.length > MAX_HEAD) return 'other';
          if (!found) continue;
          head = found.head;
          bytes = found.rest;
          const verdict = judge(head, this.job, start, end);
          if (verdict !== 'ok') return verdict;
        }
        // The end may have come closer: another connection has the rest.
        bytes = bytes.subarray(0, piece.end - piece.at);
        if (bytes.length) {
          const at = piece.at;
          piece.at += bytes.length;
          await this.write(bytes, at);
          lane.received += bytes.length;
          this.received += bytes.length;
          if (!lane.proven) this.prove(lane);
        }
        if (this.received >= this.job.total) this.end.resolve();
        if (piece.at >= piece.end) return 'ok';
      }
      return piece.at >= piece.end ? 'ok' : 'refused';
    } finally {
      curl.kill('SIGKILL');
      lane.curl = undefined;
    }
  }

  private async write(bytes: Buffer, at: number) {
    for (let done = 0; done < bytes.length; ) done += (await this.handle!.write(bytes, done, bytes.length - done, at + done)).bytesWritten;
  }

  private prove(lane: Lane) {
    lane.proven = true;
    if (!this.running && [...this.lanes.values()].filter((l) => l.proven).length >= 2) this.begin();
  }

  private begin() {
    this.running = true;
    this.tick();
  }

  private lastTick?: { at: number; received: Map<Lane, number> };
  /** Measures the speeds and, once it is under way, says how it goes. */
  private tick() {
    const now = performance.now();
    const lanes = [...this.lanes.values()];
    const seconds = (now - (this.lastTick?.at ?? now)) / 1000;
    if (seconds > 0.1) {
      for (const lane of lanes) {
        const speed = (lane.received - (this.lastTick?.received.get(lane) ?? 0)) / seconds;
        lane.speed = lane.speed ? lane.speed * 0.7 + speed * 0.3 : speed;
      }
    }
    if (!this.lastTick || seconds > 0.1) this.lastTick = { at: now, received: new Map(lanes.map((l) => [l, l.received])) };
    if (!this.running || this.over) return;
    const using = lanes.filter((l) => !l.out && l.proven);
    this.report({ state: 'running', received: this.received, speed: Math.round(using.reduce((sum, l) => sum + l.speed, 0)), connections: using.map((l) => l.connection.name) });
  }
}
