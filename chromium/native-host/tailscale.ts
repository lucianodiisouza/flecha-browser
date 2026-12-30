/**
 * Tailscale for the shell (shell/tailscale.ts), with the programs of the tailscale/tailscale
 * project, whichever are on this computer:
 *
 * - The Tailscale the computer already runs is only asked how it is and what is in its network,
 *   with `tailscale status --json`. It is never turned on or off, or changed, from here.
 * - Or a `tailscaled` of Flecha's own, in userspace mode (tailscale.com/kb/1112): no administrator
 *   rights, no change to the system's network, a folder of its own, and the network behind a
 *   SOCKS5 proxy on 127.0.0.1. It runs while the shell has a use for it, with its shields up: it
 *   would otherwise pass what the network's other devices ask of it on to this computer's 127.0.0.1.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { addressIn, coveredBy, deviceNamed, parseStatus, tailnetAddresses, type Tailnet, type TailscalePlan, type TailscaleStatus } from '../shared/tailnet';
import { socksConnect, type Target } from './socks';
import { freePort } from './wireproxy';

/** For trying it with stand-ins: a folder with a `tailscale` and a `tailscaled`, and no other place. */
const only = process.env.FLECHA_TAILSCALE_DIR;
const DIRS = only
  ? [only]
  : process.platform === 'darwin'
    ? ['/opt/homebrew/bin', '/usr/local/bin', path.join(process.env.HOME ?? '', 'go/bin')]
    : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
const APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

const runs = (file: string) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const inDirs = (name: string) => DIRS.map((dir) => path.join(dir, process.platform === 'win32' ? `${name}.exe` : name));

export interface TailscalePrograms {
  /** What can ask the computer's Tailscale, the first that answers. */
  tailscale: string[];
  /** What Flecha can run by itself: both, from one place. */
  own?: { tailscale: string; tailscaled: string };
}
export function findTailscale(): TailscalePrograms {
  // The Mac app's own program speaks for it; one from Homebrew beside it would ask another service.
  const tailscale = [...(process.platform === 'darwin' && !only ? [APP] : []), ...inDirs('tailscale')].filter(runs);
  // Its socket is a file, which Windows has another way for.
  const tailscaled = process.platform === 'win32' ? undefined : inDirs('tailscaled').find((file) => runs(file) && runs(path.join(path.dirname(file), 'tailscale')));
  return { tailscale, own: tailscaled ? { tailscaled, tailscale: path.join(path.dirname(tailscaled), 'tailscale') } : undefined };
}

/** While it is used, and while it starts. */
const POLL = 10_000;
const POLL_STARTING = 1_000;
/** Between two tabs that use it, it isn't worth stopping. */
const LINGER = 60_000;
/** For the page to sign in on, and to sign in there. */
const SIGN_IN_PAGE = 30_000;
const SIGN_IN = 15 * 60_000;
/** Unix socket files' paths have to fit in 104 bytes. */
const MAX_SOCKET_PATH = 100;

const STOPPED = 'Tailscale stopped. Flecha is starting it again';

/** `TAILSCALE_BE_CLI`: the Mac app's program would open its window otherwise. */
const ask = (file: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, TAILSCALE_BE_CLI: '1' } }, (err, out, said) => (err && !out ? reject(new Error(said.trim().split('\n').at(-1)?.slice(0, 200) || err.message)) : resolve(out))),
  );

/** Whether macOS has a proxy of its own set, which pages then go through. */
async function macProxy() {
  if (process.platform !== 'darwin') return undefined;
  const out = await ask('/usr/sbin/scutil', ['--proxy']).catch(() => undefined);
  return out === undefined ? undefined : /^\s*(HTTPEnable|HTTPSEnable|SOCKSEnable|ProxyAutoConfigEnable|ProxyAutoDiscoveryEnable) : 1$/m.test(out);
}

/** How the computer's own Tailscale is. */
export async function readTailscale(find = findTailscale): Promise<TailscaleStatus> {
  const { tailscale } = find();
  let status: TailscaleStatus = { state: 'missing', message: 'Tailscale isn’t on this computer' };
  for (const file of tailscale) {
    try {
      status = parseStatus(await ask(file, ['status', '--json']));
      break;
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      // Installed, and its service isn't running: nothing of its network can be reached.
      status = /failed to connect to local|not running|is stopped/i.test(why) ? { state: 'off', message: 'Tailscale isn’t running' } : { state: 'failed', message: `Tailscale can’t be asked how it is: ${why}` };
    }
  }
  return status;
}

export class Tailscale {
  status: TailscaleStatus | undefined;
  macProxy: boolean | undefined;
  private proxyTimer: ReturnType<typeof setTimeout> | undefined;
  private plan: TailscalePlan | undefined;
  /** The network as it was last seen. */
  private tailnet: Tailnet | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private linger: ReturnType<typeof setTimeout> | undefined;
  private own: { child: ChildProcess; port: number; socket: string; program: string; shielded?: boolean } | undefined;
  private starting: Promise<void> | undefined;
  /** Goes up each time it is stopped: one that was still being started then has to know. */
  private stops = 0;
  /** Times in a row that it ended before it was connected. */
  private fails = 0;
  /** `tailscale up`, waiting for someone to sign in. */
  private up: ChildProcess | undefined;

  constructor(
    private dir: string,
    private changed: () => void,
    private find = findTailscale,
    private lingers = LINGER,
  ) {}

  private set(status: TailscaleStatus | undefined) {
    if (status?.tailnet) this.tailnet = status.tailnet;
    if (JSON.stringify(status) === JSON.stringify(this.status)) return;
    this.status = status;
    this.changed();
  }

  /** Does as the shell asks. */
  apply(plan: TailscalePlan | undefined) {
    const before = this.plan;
    this.plan = plan;
    if (before?.way !== plan?.way) {
      void this.stopOwn();
      this.tailnet = undefined;
      this.status = undefined;
    }
    clearTimeout(this.linger);
    if (!before !== !plan) this.watchProxy();
    if (!plan) return void this.stopOwn();
    if (plan.wanted) {
      if (!before?.wanted || before.way !== plan.way) void this.look();
    } else {
      clearTimeout(this.timer);
      this.rest();
    }
  }

  /** Stops it in a while, unless something uses it again. */
  private rest() {
    clearTimeout(this.linger);
    if (this.own && !this.plan?.wanted && !this.up) this.linger = setTimeout(() => this.stopOwn(), this.lingers);
  }

  /** The proxy set in macOS may be turned on at any time, by a VPN app for example. */
  private watchProxy() {
    clearTimeout(this.proxyTimer);
    if (!this.plan) return void (this.macProxy = undefined);
    void macProxy().then((now) => {
      if (!this.plan) return;
      this.proxyTimer = setTimeout(() => this.watchProxy(), POLL);
      if (now === this.macProxy) return;
      this.macProxy = now;
      this.changed();
    });
  }

  stop() {
    this.plan = undefined;
    this.watchProxy();
    clearTimeout(this.linger);
    void this.stopOwn();
  }

  /** Asks how it is, again and again while it has a use. */
  private async look(): Promise<void> {
    clearTimeout(this.timer);
    const way = this.plan?.way;
    if (!way) return;
    const status = way === 'mac' ? await readTailscale(this.find) : await this.readOwn();
    if (this.plan?.way !== way) return;
    this.set(status);
    if (status.state === 'on') this.fails = 0;
    if (this.plan.wanted || this.up) this.lookIn(status.state === 'on' || (way === 'mac' && status.state !== 'starting') ? POLL : this.soon());
    else this.rest();
  }
  private lookIn(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.look(), ms);
  }
  /** Less and less often when it keeps ending. */
  private soon = () => POLL_STARTING * Math.min(2 ** this.fails, 60);

  // ---- one of Flecha's own ------------------------------------------------------------------

  private get folder() {
    return path.join(this.dir, 'tailscale');
  }

  private async readOwn(): Promise<TailscaleStatus> {
    const { stops } = this;
    try {
      // Everything else would go around the Mac's proxy, as Chromium takes only one setting.
      if (await macProxy()) throw new Error('macOS has a proxy set, which Flecha couldn’t keep to beside a Tailscale of its own. Use this Mac’s Tailscale instead');
      await (this.starting ??= this.start(stops).finally(() => (this.starting = undefined)));
      if (!this.own) return this.fails ? { state: 'failed', message: STOPPED } : { state: 'starting' };
      const status = parseStatus(await ask(this.own.program, [`--socket=${this.own.socket}`, 'status', '--json']));
      // Signed in before, perhaps by a Flecha that left it open to the network.
      if (status.state !== 'signin') await this.shield();
      // And told to stop.
      if (status.state === 'off') this.runUp();
      return status.state === 'off' ? { ...status, state: 'starting', message: undefined } : status;
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      if (this.own && /failed to connect to local|not running|starting/i.test(why)) return { state: 'starting' };
      return { state: this.find().own ? 'failed' : 'missing', message: why };
    }
  }

  /** Lets nobody in from the network. One that can't be told so doesn't run. */
  private async shield() {
    const { own } = this;
    if (!own || own.shielded) return;
    try {
      await ask(own.program, [`--socket=${own.socket}`, 'set', '--shields-up=true']);
      own.shielded = true;
    } catch (err) {
      if (this.own !== own) throw err;
      const fails = this.fails + 1;
      await this.stopOwn();
      this.fails = fails;
      throw new Error(`Tailscale couldn’t be closed to the network’s other devices, so it was stopped: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Unless it was stopped since `stops` was read. */
  private async start(stops: number) {
    if (this.own) return;
    const programs = this.find().own;
    if (!programs) throw new Error('Tailscale’s own program isn’t on this computer yet');
    fs.mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.folder, 0o700);
    const near = path.join(this.folder, 'socket');
    const socket = Buffer.byteLength(near) <= MAX_SOCKET_PATH ? near : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-')), 's');
    if (await answers(socket)) throw new Error('Another Flecha is running it already');
    const port = await freePort();
    if (stops !== this.stops) return;
    const args = ['--tun=userspace-networking', `--socks5-server=127.0.0.1:${port}`, `--statedir=${this.folder}`, `--socket=${socket}`, '--port=0'];
    // As with wireproxy: a shell between the two ends it when this process is gone, even killed outright.
    const child = spawn('/bin/sh', ['-c', 'exec 3<&0; "$0" "$@" & pid=$!; (read _ <&3; kill $pid) & wait $pid', programs.tailscaled, ...args], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin!.on('error', () => undefined);
    const own = (this.own = { child, port, socket, program: programs.tailscale });
    const gone = () => {
      if (this.own !== own) return;
      this.own = undefined;
      this.fails++;
      this.set({ state: 'failed', message: STOPPED, tailnet: this.tailnet });
      if (this.plan?.wanted) this.lookIn(this.soon());
    };
    child.on('error', gone);
    child.on('exit', gone);
    for (const deadline = Date.now() + 10_000; this.own === own && Date.now() < deadline; ) {
      if (await answers(socket)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Answers once it has ended. */
  private async stopOwn() {
    clearTimeout(this.timer);
    this.stops++;
    this.fails = 0;
    this.up?.kill();
    this.up = undefined;
    const { own } = this;
    this.own = undefined;
    if (!own) return;
    const ended = new Promise((resolve) => own.child.once('exit', resolve));
    own.child.stdin!.end();
    let late: ReturnType<typeof setTimeout>;
    await Promise.race([ended, new Promise((resolve) => (late = setTimeout(resolve, 5000)))]).finally(() => clearTimeout(late));
  }

  /** `tailscale up`: signs in, or goes on as before. Never this computer's DNS: Flecha looks its names up itself. */
  private runUp() {
    if (this.up || !this.own) return;
    const host = `flecha-${os.hostname().split('.')[0]}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 60);
    const up = spawn(this.own.program, [`--socket=${this.own.socket}`, 'up', '--accept-routes=true', '--accept-dns=false', '--shields-up=true', `--hostname=${host}`, `--timeout=${SIGN_IN / 1000}s`], { stdio: 'ignore' });
    this.up = up;
    const over = () => {
      if (this.up !== up) return;
      this.up = undefined;
      // It may have been started to sign in only, and nothing uses it.
      void this.look();
    };
    up.on('error', over);
    up.on('exit', over);
  }

  /** The page to sign in on; undefined if it is signed in already. */
  async signIn(): Promise<string | undefined> {
    if (this.plan?.way !== 'own') throw new Error('Choose Flecha’s own Tailscale first');
    clearTimeout(this.linger);
    return this.signInPage().finally(() => this.rest());
  }
  private async signInPage() {
    for (const deadline = Date.now() + SIGN_IN_PAGE; Date.now() < deadline; ) {
      const status = await this.readOwn();
      this.set(status);
      if (status.state === 'on') return undefined;
      if (status.state === 'failed' || status.state === 'missing') throw new Error(status.message);
      if (status.state === 'signin' && this.own) {
        this.runUp();
        const { AuthURL = '' } = JSON.parse(await ask(this.own.program, [`--socket=${this.own.socket}`, 'status', '--json'])) as { AuthURL?: string };
        if (/^https:\/\//.test(AuthURL)) {
          void this.look();
          return AuthURL;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error('Tailscale gave no page to sign in on');
  }

  /** Signs it out and forgets it, keys and all. */
  async signOut() {
    clearTimeout(this.linger);
    if (this.find().own && fs.existsSync(this.folder)) {
      await this.readOwn();
      if (this.own) await ask(this.own.program, [`--socket=${this.own.socket}`, 'logout']).catch((err) => console.error('[flecha-host] tailscale logout', err instanceof Error ? err.message : err));
    }
    // It writes there until it has ended.
    await this.stopOwn();
    this.tailnet = undefined;
    fs.rmSync(this.folder, { recursive: true, force: true });
    this.set({ state: 'signin', message: 'Tailscale is signed out' });
    if (this.plan?.wanted) setTimeout(() => void this.look(), 1000);
  }

  // ---- opening connections --------------------------------------------------------------------

  private inTailnet(host: string) {
    return coveredBy(tailnetAddresses(this.tailnet), host) || !!deviceNamed(this.tailnet, host);
  }

  /** Whether an address is kept to some Spaces and tabs, and so goes no other way than this. */
  keeps(host: string) {
    return !!this.plan && (this.inTailnet(host) || coveredBy(this.plan.addresses, host));
  }

  /** Opens a connection to one of them. */
  async open(target: Target): Promise<Duplex> {
    // On this computer's own network: added by hand, and not something Tailscale leads to.
    if (!this.inTailnet(target.host)) return connect(target);
    const mac = this.plan?.way === 'mac';
    // The computer's may be connected although it couldn't be asked: trying does no harm.
    if (this.status?.state !== 'on' && !(mac && this.status?.state === 'failed')) throw new Error(this.status?.message ?? 'Tailscale isn’t connected yet');
    // It gives the computer its names, too.
    if (mac) return connect(target);
    if (!this.own) throw new Error('Tailscale isn’t connected yet');
    // By its address: a name it doesn't know, tailscaled would ask this computer's DNS for.
    const host = addressIn(this.tailnet, target.host);
    if (!host) throw new Error(`No device of your Tailscale network is called ${target.host}`);
    const stream = await connect({ host: '127.0.0.1', port: this.own.port });
    try {
      let late: ReturnType<typeof setTimeout>;
      await Promise.race([socksConnect(stream, { host, port: target.port }), new Promise<never>((_, reject) => (late = setTimeout(() => reject(new Error('The device took too long to answer')), 30_000)))]).finally(() => clearTimeout(late));
      return stream;
    } catch (err) {
      stream.destroy();
      throw err;
    }
  }
}

const answers = (socket: string) =>
  new Promise<boolean>((resolve) => {
    const client = net.connect(socket);
    client.on('connect', () => (client.destroy(), resolve(true)));
    client.on('error', () => resolve(false));
  });

function connect({ host, port }: Target): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const stream = net.connect({ host: host.replace(/^\[(.*)\]$/, '$1'), port });
    const timer = setTimeout(() => stream.destroy(new Error('It doesn’t answer')), 20_000);
    stream.once('error', (err) => (clearTimeout(timer), reject(err)));
    stream.once('connect', () => {
      clearTimeout(timer);
      stream.on('error', () => stream.destroy());
      resolve(stream.setNoDelay(true));
    });
  });
}
