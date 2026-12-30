/**
 * Flecha's own Tor: a `tor` already on this computer (Homebrew's, or the one inside Tor
 * Browser), run with its own data in Flecha's folder. Apart from any other Tor here: it never
 * uses port 9050, and answers on a socket file only this user can open rather than on a port.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { TorStatus } from '../shared/connection';
import type { Login } from './socks';

const PLACES =
  process.platform === 'darwin'
    ? ['/opt/homebrew/bin/tor', '/usr/local/bin/tor', '/opt/local/bin/tor', '/Applications/Tor Browser.app/Contents/MacOS/Tor/tor']
    : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, process.platform === 'win32' ? 'tor.exe' : 'tor'));

/** The `tor` to run, if there is one. */
export function findTor(): string | undefined {
  return PLACES.find((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** Where Tor listens: a socket file, or a port where that can't be. */
export type TorAddress = { path: string } | { host: string; port: number };

/** macOS allows a socket file's path 104 bytes. */
const MAX_SOCKET_PATH = 100;
const RESTART_FIRST = 1_000;
const RESTART_MAX = 60_000;
/** Tor can wait minutes on a slow first relay; started again, it goes on from what it has with another. */
const STALLED = 60_000;

const quote = (text: string) => `"${text.replace(/[\\"]/g, '\\$&')}"`;

/** What Tor is told, on its stdin: arguments would show the upstream login to every program that lists processes. */
export function torrc(dir: string, socket: string | undefined, upstream?: Login & { port: number }) {
  return [
    `DataDirectory ${quote(dir)}`,
    `PidFile ${quote(path.join(dir, 'pid'))}`,
    // ExtendedErrors: why an onion site didn't open. KeepAlive…: a circuit isn't changed under a page still using it.
    `SocksPort ${socket ? `unix:${quote(socket)}` : '127.0.0.1:auto'} IsolateSOCKSAuth KeepAliveIsolateSOCKSAuth ExtendedErrors`,
    'ControlPort 0',
    'ClientOnly 1',
    'AvoidDiskWrites 1',
    'Log notice stdout',
    // Tor stops by itself if this process is killed.
    `__OwningControllerProcess ${process.pid}`,
    ...(upstream ? [`Socks5Proxy 127.0.0.1:${upstream.port}`, `Socks5ProxyUsername ${upstream.username}`, `Socks5ProxyPassword ${upstream.password}`] : []),
    '',
  ].join('\n');
}

/**
 * A Tor left by a host that was killed notices within 15 seconds; its successor doesn't wait.
 * Only one that has lost its parent: another Flecha may be running the one in this folder.
 */
function endOrphan(dir: string) {
  try {
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    if (!(pid > 1)) return;
    const [parent, command = ''] = execFileSync('/bin/ps', ['-ww', '-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/ +(.*)/);
    if (parent === '1' && command.includes(dir)) process.kill(pid, 'SIGKILL');
  } catch {
    // None, or already gone.
  }
}

export class Tor {
  status: TorStatus = { state: 'off', progress: 0 };
  address: TorAddress | undefined;
  private process: ChildProcess | undefined;
  private wanted: { upstream?: Login & { port: number } } | undefined;
  private restart: ReturnType<typeof setTimeout> | undefined;
  private stalled: ReturnType<typeof setTimeout> | undefined;
  private delay = RESTART_FIRST;
  /** Another Flecha (a test profile, say) may be using the first folder: then the next. */
  private folder = 1;

  constructor(
    private dir: string,
    private changed: () => void,
    private find = findTor,
  ) {}

  private set(status: TorStatus) {
    this.status = status;
    this.changed();
  }

  start(upstream?: Login & { port: number }) {
    if (this.wanted && this.wanted.upstream?.port === upstream?.port && (this.process || this.restart)) return;
    this.halt();
    this.wanted = { upstream };
    this.delay = RESTART_FIRST;
    this.run();
  }

  stop() {
    if (!this.wanted) return;
    this.wanted = undefined;
    this.halt();
    this.set({ state: 'off', progress: 0 });
  }

  private halt() {
    clearTimeout(this.stalled);
    clearTimeout(this.restart);
    this.restart = undefined;
    const old = this.process;
    this.process = undefined;
    this.address = undefined;
    old?.kill('SIGTERM');
  }

  private run() {
    const file = this.find();
    if (!file) return this.set({ state: 'missing', progress: 0, message: 'Tor isn’t on this computer yet.' });
    const dir = path.join(this.dir, this.folder > 1 ? `tor-${this.folder}` : 'tor');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    if (process.platform !== 'win32') endOrphan(dir);
    const socketPath = path.join(dir, 'socks');
    const socket = process.platform !== 'win32' && Buffer.byteLength(socketPath) <= MAX_SOCKET_PATH ? socketPath : undefined;
    // No settings but these: not the user's own torrc, nor the defaults next to the binary.
    const child = spawn(file, ['--defaults-torrc', path.join(dir, 'no-defaults'), '--ignore-missing-torrc', '-f', '-'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] });
    this.process = child;
    this.set({ state: 'starting', progress: 0 });
    const watch = () => {
      clearTimeout(this.stalled);
      this.stalled = setTimeout(() => this.process === child && (this.halt(), this.run()), STALLED);
    };
    watch();
    child.stdin!.on('error', () => undefined);
    child.stdin!.end(torrc(dir, socket, this.wanted?.upstream));

    let line = '';
    let warning: string | undefined;
    child.stdout!.on('data', (data: Buffer) => {
      if (this.process !== child) return;
      const lines = (line + data.toString()).split('\n');
      line = lines.pop()!;
      for (const text of lines) {
        const port = /Opened Socks listener.* on 127\.0\.0\.1:(\d+)/.exec(text)?.[1];
        if (port) this.address = { host: '127.0.0.1', port: Number(port) };
        else if (/Opened Socks listener/.test(text) && socket) this.address = { path: socket };
        if (/another Tor process is running/i.test(text)) this.folder = (this.folder % 5) + 1;
        const step = /Bootstrapped (\d+)%(?: \([^)]*\))?: (.+)/.exec(text);
        if (step) {
          const progress = Number(step[1]);
          watch();
          if (progress === 100) {
            clearTimeout(this.stalled);
            this.delay = RESTART_FIRST;
          }
          this.set({ state: progress === 100 ? 'on' : 'starting', progress, message: progress === 100 ? undefined : step[2].trim() });
        } else if (/\[(warn|err)\]/.test(text)) {
          warning = text.replace(/^.*\[(?:warn|err)\]\s*/, '');
          // Stuck on the way: Tor goes on trying, and says why it isn't getting there.
          if (/Problem bootstrapping/.test(text)) this.set({ ...this.status, message: /\)\. \((.+?);/.exec(text)?.[1] ?? 'Tor can’t reach its network yet' });
        }
      }
    });
    const gone = (why: string) => {
      if (this.process !== child) return;
      clearTimeout(this.stalled);
      this.process = undefined;
      this.address = undefined;
      if (!this.wanted) return;
      this.set({ state: 'failed', progress: 0, message: why });
      this.restart = setTimeout(() => {
        this.restart = undefined;
        if (this.wanted) this.run();
      }, this.delay);
      this.delay = Math.min(this.delay * 2, RESTART_MAX);
    };
    child.on('error', (err) => gone(`Tor couldn’t start: ${err.message}`));
    child.on('exit', () => gone(warning ? `Tor stopped: ${warning}` : 'Tor stopped. Flecha is starting it again.'));
  }
}
