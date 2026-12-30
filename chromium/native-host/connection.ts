/**
 * The native host's half of Settings › Connection: runs the relay, Tor and wireproxy as the
 * shell's plan asks, opens each connection along its route, and reports how they are doing.
 *
 * The order of a route is the order things are dialled in: a stream to the first hop, then
 * through it to the next, and at last to the site. Tor makes its own way to its network, so
 * what comes before it in a route is given to it as the proxy to go through (torThrough).
 */
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';
import { isLoopback, isOnionHost, needsRelay, routeName, ROUTES, routeState, secretName, type ConnectionPlan, type ConnectionStatus, type Hops, type RouteName, type SavedProxy, type WindowOptions } from '../shared/connection';
import { watchMacProxy } from './macProxy';
import { madeBy, startWindow, type PrivateWindow } from './privateWindow';
import { Relay } from './relay';
import { httpConnect, ProxyError, socksConnect, socksDoor, socksGreet, type Login, type Target } from './socks';
import { findTailscale, Tailscale } from './tailscale';
import { findTor, Tor } from './tor';
import { startWireproxy, type Tunnel } from './wireproxy';

/** To a proxy, its login included. */
const PROXY_TIMEOUT = 20_000;
/** To a site through Tor, which gives up by itself after two minutes. */
const TOR_TIMEOUT = 125_000;
/** How often private windows are counted. In rounds, not by the clock: asleep, none of us counts. */
const ROUND = 5_000;
/** Their shell speaks every 2 seconds: after so many rounds without a word it is gone, */
const QUIET = 6;
/** and after so many it never came. */
const NEVER = 24;
/** So many rounds in which only the other copy spoke, and this one is gone: nothing here is asleep. */
const MISSED = 3;

export interface ConnectionOptions {
  /** Flecha's folder, for Tor's data. */
  dir: string;
  /** From the keychain. */
  readSecret(name: string): Promise<string | undefined>;
  onStatus(status: ConnectionStatus): void;
  startWindow?: typeof startWindow;
  findTor?: () => string | undefined;
  findWireproxy?: () => string | undefined;
  watchMacProxy?: typeof watchMacProxy;
  findTailscale?: typeof findTailscale;
  /** How long Flecha's own Tailscale stays once nothing uses it. */
  lingers?: number;
  round?: number;
}

function within<T>(ms: number, work: Promise<T>, late: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(late()), ms)))]).finally(() => clearTimeout(timer));
}

interface OpenWindow {
  window?: PrivateWindow;
  options: WindowOptions;
  /** What the two copies of its shell last said, the incognito one ('private') and the regular one, and how long ago. */
  shells: Map<string, { windows: number; spoke: boolean; quiet: number; missed: number }>;
  quiet: number;
}

export class Connection {
  private plan: ConnectionPlan | undefined;
  private relay: Relay | undefined;
  private tor: Tor;
  readonly tailscale: Tailscale;
  private door: { port: number; close(): void } | undefined;
  private doorLogin: Login | undefined;
  private tunnels = new Map<string, Promise<Tunnel>>();
  private secrets = new Map<string, Promise<string | undefined>>();
  private problems: Record<string, string> = {};
  private applying = Promise.resolve();
  private sent = '';
  /** The private windows that are open, by their session with the relay. */
  private windows = new Map<string, OpenWindow>();
  private nextWindow = 1;
  private macProxy: boolean | null | undefined;
  private unwatch: (() => void) | undefined;
  private rounds: ReturnType<typeof setInterval> | undefined;

  constructor(private options: ConnectionOptions) {
    this.tor = new Tor(options.dir, () => this.report(), options.findTor ?? findTor);
    this.tailscale = new Tailscale(options.dir, () => this.report(), options.findTailscale, options.lingers);
  }

  status(): ConnectionStatus {
    return {
      relay: this.relay?.port ? { port: this.relay.port, password: this.relay.normal.password } : undefined,
      tor: this.tor.status,
      problems: { ...this.problems },
      windows: this.windows.size || undefined,
      tailscale: this.tailscale.status,
      macProxy: this.macProxy ?? this.tailscale.macProxy ?? this.macProxy,
    };
  }

  private report(always = false) {
    const status = this.status();
    const json = JSON.stringify(status);
    if (!always && json === this.sent) return;
    this.sent = json;
    this.options.onStatus(status);
  }

  /** Makes it so, one plan after the other. Always answers with the status, changed or not. */
  apply(plan: ConnectionPlan): Promise<void> {
    return this.next(() => this.change(plan)).then(() => this.report(true));
  }

  /** One change after the other. */
  private next(change: () => Promise<void>): Promise<void> {
    this.applying = this.applying.then(change).catch((err) => console.error('[flecha-host] connection', err));
    return this.applying;
  }

  private async change(plan: ConnectionPlan) {
    const before = this.plan;
    this.plan = plan;
    // A password may be new although nothing else is.
    this.secrets.clear();
    this.problems = {};
    const proxy = (from: ConnectionPlan | undefined, id: string) => JSON.stringify(from?.proxies.find((p) => p.id === id));
    const changed = (id: string) => proxy(before, id) !== proxy(plan, id);

    // Nothing stays open along a way that is no longer the chosen one.
    const way = (from: ConnectionPlan | undefined, route: RouteName) => JSON.stringify([from?.routes[route], from?.routes.tor]);
    for (const route of ROUTES) if (way(before, route) !== way(plan, route) || plan.routes[route].some(changed)) this.relay?.cutRoute(route);
    const used = this.used();
    for (const [id, tunnel] of this.tunnels) {
      if (used.has(id) && !changed(id)) continue;
      this.tunnels.delete(id);
      void tunnel.then((t) => t.stop(), () => undefined);
    }

    this.tailscale.apply(plan.tailscale);
    if (before?.torThrough !== plan.torThrough || (plan.torThrough && changed(plan.torThrough))) this.stopTor();
    if (plan.watchMacProxy) await this.watch();
    await this.run();
    // Said right away rather than at the first page: a wrong password, a proxy that is off.
    if (this.relay) for (const id of used) if (!plan.proxies.find((p) => p.id === id)?.overTor) void this.greet(id);
  }

  /** Keeps an eye on macOS's own proxy. Not without a Tor, which every onion site needs: this program would stay open for nothing. */
  private async watch() {
    if (!this.unwatch && (this.options.findTor ?? findTor)()) {
      this.unwatch = await (this.options.watchMacProxy ?? watchMacProxy)((set) => {
        this.macProxy = set;
        this.report();
      });
    }
    this.macProxy ??= null;
  }

  /** Whether Tor has a use: normal windows', or a private one's, which goes on until it is closed. */
  private get torWanted() {
    const open: RouteName[] = ['normal', ...[...this.windows.values()].map(({ options }) => options.route)];
    return open.some((route) => !!this.plan?.routes[route].includes('tor'));
  }

  /** The proxies in use. */
  private used() {
    const { plan } = this;
    if (!plan) return new Set<string>();
    const used = new Set([...plan.routes.normal, ...(this.torWanted ? plan.routes.tor : [])]);
    used.delete('tor');
    return used;
  }

  /** Has the relay and Tor running if they have a use, and not otherwise. */
  private async run() {
    const { plan } = this;
    if (!plan || (!needsRelay(plan) && !this.windows.size)) {
      this.relay?.stop();
      this.relay = undefined;
      return this.stopTor();
    }
    if (!this.relay) {
      const relay = new Relay((route, target, isolation, session) => this.dial(route, target, isolation, session), {
        describe: (route) => ({ route, way: routeName(this.plan?.routes[route] ?? [], this.plan ?? { proxies: [] }), tor: !!this.plan?.routes[route].includes('tor'), exit: this.plan?.routes[route].at(-1) === 'tor' ? 'tor' : 'proxy', ...this.state(route) }),
        renew: (session) => {
          const old = this.windows.get(session.name);
          if (old) void this.openWindow({ ...old.options, url: undefined }).then(() => old.window?.close(), (err) => console.error('[flecha-host] connection', err));
        },
        seen: ({ name }, copy, windows) => {
          this.windows.get(name)?.shells.set(copy, { windows, spoke: true, quiet: 0, missed: 0 });
          if (!windows) this.endIfClosed(name);
        },
        isFrom: (name, port) => madeBy(port, relay.port ?? 0, this.windows.get(name)?.window?.pid),
      });
      await relay.start();
      this.relay = relay;
    }
    if (!this.torWanted) this.stopTor();
    else if (!plan.torThrough) {
      if (this.door) this.stopTor();
      this.tor.start();
    } else {
      this.doorLogin ??= { username: 'flecha', password: randomBytes(24).toString('hex') };
      this.door ??= await socksDoor(this.doorLogin, (target) => this.through([plan.torThrough!], target, ''));
      this.tor.start({ ...this.doorLogin, port: this.door.port });
    }
  }

  private stopTor() {
    this.tor.stop();
    this.door?.close();
    this.door = undefined;
  }

  private state(route: RouteName) {
    const { plan } = this;
    if (!plan?.routes[route].length) return { state: 'down', message: 'Normal windows go direct now, and this window never does.' } as const;
    return routeState(plan.routes[route], this.status(), plan.proxies);
  }

  /** Opens a private window that goes a route from its first request to its last. */
  async openWindow(options: WindowOptions) {
    const name = `window-${this.nextWindow++}`;
    const entry: OpenWindow = { options, shells: new Map(), quiet: 0 };
    let relay: Relay | undefined;
    const closed = () => {
      relay?.removeSession(name);
      this.windows.delete(name);
      if (!this.windows.size) this.rounds = void clearInterval(this.rounds);
      void this.next(() => this.run()).then(() => this.report());
    };
    // Counted before it is there, so that what it goes through starts, and stays.
    this.windows.set(name, entry);
    this.rounds ??= setInterval(() => this.count(), this.options.round ?? ROUND);
    try {
      await this.next(() => this.run());
      relay = this.relay;
      if (!relay?.port) throw new Error('The connection isn’t there yet');
      relay.addSession(name, options.route, { url: options.url, preferences: options.preferences });
      entry.window = (this.options.startWindow ?? startWindow)({ port: relay.port, name }, closed);
      this.report();
    } catch (err) {
      closed();
      throw err;
    }
  }

  private count() {
    for (const [name, entry] of this.windows) {
      entry.quiet++;
      const shells = [...entry.shells.values()];
      const awake = shells.some(({ spoke }) => spoke);
      for (const shell of shells) {
        shell.quiet = shell.spoke ? 0 : shell.quiet + 1;
        shell.missed = shell.spoke ? 0 : shell.missed + Number(awake);
        shell.spoke = false;
      }
      this.endIfClosed(name);
    }
  }

  /**
   * Ends a private window's Flecha when its last window has closed: on macOS it would stay, with
   * its folder, and Tor for it. It says so itself if it still can; otherwise it goes quiet.
   */
  private endIfClosed(name: string) {
    const entry = this.windows.get(name);
    if (!entry) return;
    const open = [...entry.shells.values()].some(({ windows, quiet, missed }) => windows > 0 && quiet < QUIET && missed < MISSED);
    if (entry.shells.has('private') ? !open : entry.quiet >= NEVER) entry.window?.close();
  }

  /** Resolves once its windows have closed, or haven't in a moment. */
  async stop() {
    clearInterval(this.rounds);
    this.unwatch?.();
    for (const { window } of this.windows.values()) window?.close();
    this.plan = undefined;
    this.relay?.stop();
    this.relay = undefined;
    this.stopTor();
    this.tailscale.stop();
    for (const tunnel of this.tunnels.values()) void tunnel.then((t) => t.stop(), () => undefined);
    this.tunnels.clear();
    for (let i = 0; i < 25 && this.windows.size; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // ---- opening connections ------------------------------------------------------------

  private dial(route: RouteName, target: Target, isolation: string, session: string): Promise<Duplex> {
    const { plan } = this;
    if (!plan) throw new Error('Flecha is changing its connection');
    let hops: Hops = plan.routes[route];
    if (isOnionHost(target.host)) {
      if (!hops.includes('tor')) throw new Error('Onion sites open only where everything goes through Tor');
      // By Tor alone: a proxy behind it has no way there.
      hops = plan.routes.tor;
    }
    if (this.tailscale.keeps(target.host)) {
      // Refused to other tabs before it gets here. A private window's Flecha knows nothing of this.
      if (session !== 'normal' || hops.includes('tor')) throw new Error('Tailscale is only for normal windows that don’t go through Tor');
      return this.tailscale.open(target);
    }
    // Only a private window sends these here (privateWindow.ts), and a proxy would take them for its own computer's.
    if (isLoopback(`http://${target.host.replace(/\.$/, '')}/`)) throw new Error('This computer’s own addresses don’t open in a private window');
    // Never direct from here: a route with nothing on it wasn't meant to come this way.
    if (!hops.length) throw new Error('These windows aren’t set to go through Flecha’s relay');
    return this.through(hops, target, isolation);
  }

  private async through(hops: Hops, target: Target, isolation: string): Promise<Duplex> {
    // Tor already goes through what comes before it.
    const way = hops.slice(Math.max(hops.lastIndexOf('tor'), 0));
    let stream: Duplex | undefined;
    try {
      for (const [i, hop] of way.entries()) {
        const next = i + 1 < way.length ? this.proxy(way[i + 1]) : target;
        const from: Duplex | undefined = stream;
        try {
          stream = await this.step(hop, from, next, isolation, (made) => (stream = made));
        } catch (err) {
          if (err instanceof ProxyError) this.problem(hop, err.message);
          // Tor or the proxy before couldn't get to the next one.
          else if (i + 1 < way.length) this.problem(way[i + 1], `It can’t be reached through ${hop === 'tor' ? 'Tor' : this.proxy(hop).name}: ${lower(err)}`);
          throw err;
        }
        this.problem(hop, undefined);
      }
      return stream!;
    } catch (err) {
      stream?.destroy();
      throw err;
    }
  }

  private proxy(id: string): SavedProxy {
    const proxy = this.plan?.proxies.find((p) => p.id === id);
    if (!proxy) throw new ProxyError('This proxy was removed');
    return proxy;
  }

  private problem(id: string, message: string | undefined) {
    if (id === 'tor' || this.problems[id] === message) return;
    if (message) this.problems[id] = message;
    else delete this.problems[id];
    this.report();
  }

  /** Through one hop to `next`, over `from` (the hop before) or a connection of its own. `made` gets each stream as it opens, to close if the rest fails. */
  private async step(hop: string, from: Duplex | undefined, next: Target, isolation: string, made: (stream: Duplex) => void): Promise<Duplex> {
    if (hop === 'tor') {
      const { address } = this.tor;
      if (!address || this.tor.status.state !== 'on') throw new Error('Tor isn’t connected yet');
      const stream = await opened(net.connect(address), 'Tor isn’t answering');
      made(stream);
      await within(TOR_TIMEOUT, socksConnect(stream, next, { username: isolation || 'flecha', password: 'x' }), () => new Error('The site took too long to answer'));
      return stream;
    }
    const proxy = this.proxy(hop);
    const { stream, login } = await this.enter(proxy, from, made);
    const asked = proxy.kind === 'http' || proxy.kind === 'https' ? httpConnect(stream, next, login) : socksConnect(stream, next, login);
    await within(from ? TOR_TIMEOUT : PROXY_TIMEOUT * 2, asked, () => new Error('The site took too long to answer'));
    return stream;
  }

  /** A stream to a proxy, encrypted when it is an HTTPS one, and what to log in with. */
  private async enter(proxy: SavedProxy, from: Duplex | undefined, made: (stream: Duplex) => void): Promise<{ stream: Duplex; login?: Login }> {
    if (proxy.kind === 'wireguard') {
      const tunnel = await this.tunnel(proxy);
      return { stream: await opened(net.connect(tunnel.port, '127.0.0.1'), 'wireproxy isn’t answering'), login: tunnel.login };
    }
    const secret = proxy.hasSecret ? await this.secret(proxy.id) : undefined;
    if (proxy.hasSecret && secret === undefined) throw new ProxyError('Its password isn’t in the keychain any more. Type it again in Settings.');
    const login = proxy.username || secret ? { username: proxy.username ?? '', password: secret ?? '' } : undefined;
    const { host, port } = proxy;
    let stream = from ?? (await opened(net.connect({ host, port }), 'It can’t be reached'));
    made(stream);
    if (proxy.kind === 'https') {
      const secure = tls.connect({ socket: stream, servername: net.isIP(host) ? undefined : host, host, ALPNProtocols: ['http/1.1'] } as tls.ConnectionOptions);
      stream = await opened(secure, 'Its certificate can’t be trusted', 'secureConnect');
      made(stream);
    }
    return { stream, login };
  }

  private secret(id: string) {
    let secret = this.secrets.get(id);
    if (!secret) this.secrets.set(id, (secret = this.options.readSecret(secretName(id))));
    return secret;
  }

  private tunnel(proxy: SavedProxy): Promise<Tunnel> {
    let tunnel = this.tunnels.get(proxy.id);
    if (!tunnel) {
      const gone = (why: string) => {
        // The next page starts it again.
        if (this.tunnels.get(proxy.id) === tunnel) this.tunnels.delete(proxy.id);
        this.problem(proxy.id, why);
      };
      tunnel = this.secret(proxy.id).then((file) => {
        if (!file) throw new ProxyError('Its WireGuard file isn’t in the keychain any more. Add it again in Settings.');
        return startWireproxy(file, this.options.dir, gone, this.options.findWireproxy);
      });
      this.tunnels.set(proxy.id, tunnel);
      tunnel.catch(() => this.tunnels.get(proxy.id) === tunnel && this.tunnels.delete(proxy.id));
    }
    return tunnel.catch((err) => {
      throw new ProxyError(err instanceof Error ? err.message : String(err));
    });
  }

  /** Tries a proxy without a site. */
  private async greet(id: string) {
    let stream: Duplex | undefined;
    try {
      const proxy = this.proxy(id);
      const entered = await this.enter(proxy, undefined, (made) => (stream = made));
      stream = entered.stream;
      if (proxy.kind === 'socks5') await within(PROXY_TIMEOUT, socksGreet(stream, entered.login), () => new ProxyError('It doesn’t answer'));
      this.problem(id, undefined);
    } catch (err) {
      this.problem(id, err instanceof Error ? err.message : String(err));
    } finally {
      stream?.destroy();
    }
  }
}

const lower = (err: unknown) => {
  const text = err instanceof Error ? err.message : String(err);
  return text[0].toLowerCase() + text.slice(1);
};

/** Resolves once a stream is open; if it doesn't, the proxy is at fault. */
function opened<T extends net.Socket>(stream: T, why: string, event = 'connect'): Promise<T> {
  return new Promise((resolve, reject) => {
    const fail = (err?: Error) => {
      clearTimeout(timer);
      stream.destroy();
      reject(new ProxyError(err?.message ? `${why} (${err.message})` : why));
    };
    const timer = setTimeout(fail, PROXY_TIMEOUT);
    stream.once('error', fail);
    stream.once(event, () => {
      clearTimeout(timer);
      stream.off('error', fail);
      stream.on('error', () => stream.destroy());
      if (stream instanceof tls.TLSSocket === false) stream.setNoDelay(true).setKeepAlive(true, 60_000);
      resolve(stream);
    });
  });
}

export const defaultDir = (appSupport: (...parts: string[]) => string) => process.env.FLECHA_CONNECTION_DIR || path.join(appSupport('Flecha Browser'), 'Connection');
