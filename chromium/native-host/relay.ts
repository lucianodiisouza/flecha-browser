/**
 * The relay Chromium sends pages to whenever they don't go direct: an HTTP proxy on 127.0.0.1,
 * on a port of its own each time. It does what Chromium can't: log in to a SOCKS5 proxy, go
 * through several proxies in a row, and give each site its own Tor circuit.
 *
 * Other programs on this computer can find the port, so every request has to log in (HTTP
 * Basic) with a password made up at each start, which only the shell is told. That is why it
 * speaks HTTP and not SOCKS5, for which Chromium has no login. Normal windows and each private
 * one log in as a session of their own, so they never share a way out, or a circuit, by mistake.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { RELAY_HOST, RELAY_KEY_HEADER, siteOf, type RelayAnswer, type RouteName, type WindowClaim } from '../shared/connection';
import { join, type Target } from './socks';

/** Opens a connection for a session's route. `isolation` differs wherever Tor must use another circuit. */
export type Dial = (route: RouteName, target: Target, isolation: string, session: string) => Promise<Duplex>;

export interface Session {
  name: string;
  route: RouteName;
  password: string;
}

export interface RelayHooks {
  describe(route: RouteName): Omit<RelayAnswer, 'why'>;
  /** A private window asked for New Identity: a new window takes its place. */
  renew(session: Session): void;
  /** A copy of a private window's shell is there, and sees this many windows. */
  seen(session: Session, copy: string, windows: number): void;
  /** Whether a connection from this port is that private window's own. */
  isFrom(name: string, port: number): Promise<boolean>;
}

/** How long a private window has to come for its password. */
const CLAIM_LASTS = 60_000;

const secret = () => randomBytes(24).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/** Between Chromium and its proxy only, or about this one connection: never sent on. */
const HOP_BY_HOP = /^(connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade)$/i;
/** Failures remembered, for the page that says why a site didn't open. */
const MAX_FAILURES = 200;

/** Does what a request asks; if that fails in a way nothing here foresaw, its connection ends. */
async function orEnd(socket: Duplex, work: () => unknown) {
  try {
    await work();
  } catch (err) {
    console.error('[flecha-host] relay', err instanceof Error ? err.message : err);
    socket.destroy();
  }
}

const withoutHopByHop = (raw: string[], keep?: RegExp) => {
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 2) if (!HOP_BY_HOP.test(raw[i]) || keep?.test(raw[i])) out.push(raw[i], raw[i + 1]);
  return out;
};

/** Plain http:// pages, kept alive per site as Chromium would, over connections of the relay's making. */
class SiteAgent extends http.Agent {
  constructor(private open: (target: Target) => Promise<Duplex>) {
    super({ keepAlive: true, maxSockets: 6 });
  }
  createConnection(options: { host?: string | null; port?: number | string | null }, done?: (err: Error | null, stream: Duplex) => void) {
    this.open({ host: options.host ?? '', port: Number(options.port) || 80 }).then(
      (stream) => done?.(null, stream),
      (err) => done?.(err, undefined as unknown as Duplex),
    );
    return undefined as unknown as Duplex;
  }
}

export class Relay {
  readonly normal: Session = { name: 'normal', route: 'normal', password: secret() };
  port: number | undefined;
  private sessions = new Map<string, Session>([['normal', this.normal]]);
  private claims = new Map<string, WindowClaim>();
  private server: http.Server | undefined;
  /** What is open, by session and site, to be cut when either changes its way. */
  private open = new Map<string, Set<Duplex>>();
  private agents = new Map<string, SiteAgent>();
  private failures = new Map<string, string>();
  /** Counts up with each New Identity, by session, and New Circuit, by session and site. */
  private identities = new Map<string, number>();
  private circuits = new Map<string, number>();
  private clients = new Set<Duplex>();
  /** So that circuits of two runs of Flecha have nothing in common for Tor. */
  private salt = randomBytes(16).toString('hex');

  constructor(
    private dial: Dial,
    private hooks: RelayHooks,
  ) {}

  /** A private window's session. Its shell comes for the password, once. */
  addSession(name: string, route: RouteName, claim: Omit<WindowClaim, 'password'>) {
    const session: Session = { name, route, password: secret() };
    this.sessions.set(name, session);
    this.claims.set(name, { ...claim, password: session.password });
    setTimeout(() => this.claims.delete(name), CLAIM_LASTS).unref();
  }

  removeSession(name: string) {
    this.sessions.delete(name);
    this.claims.delete(name);
    this.cut(name);
  }

  start(): Promise<number> {
    const server = http.createServer({ maxHeaderSize: 512 * 1024, keepAliveTimeout: 0, requestTimeout: 0 });
    this.server = server;
    server.on('connection', (socket) => {
      this.clients.add(socket);
      socket.on('close', () => this.clients.delete(socket));
    });
    server.on('clientError', (_err, socket) => socket.destroy());
    // Whatever a page or a site gets wrong ends its own connection, never this process.
    server.on('request', (req, res) => void orEnd(req.socket, () => this.request(req, res)));
    server.on('connect', (req, socket, head) => void orEnd(socket, () => this.connect(req, socket, head)));
    return new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => resolve((this.port = (server.address() as AddressInfo).port)));
    });
  }

  stop() {
    this.server?.close();
    this.server = undefined;
    this.port = undefined;
    for (const name of this.sessions.keys()) this.cut(name);
    for (const client of this.clients) client.destroy();
  }

  /** Closes what every session on a route has open. */
  cutRoute(route: RouteName) {
    for (const session of this.sessions.values()) if (session.route === route) this.cut(session.name);
  }

  /** Closes what a session has open, or only what it has open to one site. */
  private cut(name: string, site?: string) {
    const start = site === undefined ? `${name}/` : `${name}/${site}/`;
    for (const [key, agent] of this.agents) {
      if (!key.startsWith(start)) continue;
      agent.destroy();
      this.agents.delete(key);
    }
    for (const [key, streams] of this.open) {
      if (!key.startsWith(start)) continue;
      this.open.delete(key);
      for (const stream of streams) stream.destroy();
    }
  }

  /** New circuits for all a session opens from now on. */
  private newIdentity(name: string) {
    this.identities.set(name, (this.identities.get(name) ?? 0) + 1);
    for (const key of [...this.circuits.keys(), ...this.failures.keys()]) {
      if (!key.startsWith(`${name}/`)) continue;
      this.circuits.delete(key);
      this.failures.delete(key);
    }
    this.cut(name);
  }

  /** A new circuit for one site. */
  private newCircuit(name: string, host: string) {
    const site = siteOf(host);
    this.circuits.set(`${name}/${site}`, (this.circuits.get(`${name}/${site}`) ?? 0) + 1);
    this.cut(name, site);
  }

  private key(name: string, host: string) {
    const site = siteOf(host);
    return `${name}/${site}/${this.identities.get(name) ?? 0}/${this.circuits.get(`${name}/${site}`) ?? 0}`;
  }

  /** Who logged in, if the password is right. */
  private session(req: http.IncomingMessage): Session | undefined {
    const [, encoded = ''] = /^Basic (\S+)$/i.exec(req.headers['proxy-authorization'] ?? '') ?? [];
    const [, password = ''] = /^flecha:(.*)$/.exec(Buffer.from(encoded, 'base64').toString()) ?? [];
    return [...this.sessions.values()].find((session) => same(password, session.password));
  }

  private async reach(session: Session, target: Target): Promise<Duplex> {
    const { name } = session;
    const key = this.key(name, target.host);
    const failure = `${name}/${target.host.toLowerCase()}`;
    try {
      const stream = await this.dial(session.route, target, createHash('sha256').update(`${this.salt}/${key}`).digest('hex'), name);
      // Its identity or circuit changed while it was being opened: it belongs to the old one.
      if (key !== this.key(name, target.host) || !this.server || !this.sessions.has(name)) {
        stream.destroy();
        throw new Error('The way there changed while this page was opening');
      }
      this.failures.delete(failure);
      const streams = this.open.get(key) ?? new Set();
      this.open.set(key, streams.add(stream));
      stream.on('close', () => {
        streams.delete(stream);
        if (!streams.size && this.open.get(key) === streams) this.open.delete(key);
      });
      return stream;
    } catch (err) {
      this.failures.delete(failure);
      this.failures.set(failure, err instanceof Error ? err.message : String(err));
      if (this.failures.size > MAX_FAILURES) this.failures.delete(this.failures.keys().next().value!);
      throw err;
    }
  }

  /** https:// and WebSockets: Chromium asks for a tunnel to the site. */
  private async connect(req: http.IncomingMessage, client: Duplex, head: Buffer) {
    client.on('error', () => client.destroy());
    const refuse = (status: string, extra = '') => client.end(`HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`);
    const session = this.session(req);
    if (!session) return refuse('407 Proxy Authentication Required', 'Proxy-Authenticate: Basic realm="Flecha"\r\n');
    const [, host, port] = /^(\[[\da-f:.]+\]|[^\s:/@]+):(\d{1,5})$/i.exec(req.url ?? '') ?? [];
    if (!host || Number(port) > 65535) return refuse('400 Bad Request');
    let far: Duplex;
    try {
      far = await this.reach(session, { host, port: Number(port) });
    } catch {
      return refuse('502 Bad Gateway');
    }
    if (client.destroyed) return far.destroy();
    client.write('HTTP/1.1 200 Connection established\r\n\r\n');
    if (head.length) far.write(head);
    join(client, far);
  }

  /** http:// pages come whole, with the address in full. */
  private async request(req: http.IncomingMessage, res: http.ServerResponse) {
    const session = this.session(req);
    let url: URL | undefined;
    try {
      url = new URL(req.url ?? '');
    } catch {
      // Not a request to a proxy.
    }
    if (!session && url?.hostname === RELAY_HOST && url.pathname === '/claim') {
      const name = url.searchParams.get('window') ?? '';
      const claim = this.claims.get(name);
      if (claim && (await this.hooks.isFrom(name, req.socket.remotePort ?? 0)) && this.claims.delete(name)) return this.say(res, claim);
    }
    if (!session) return void res.writeHead(407, { 'proxy-authenticate': 'Basic realm="Flecha"', 'content-length': 0 }).end();
    if (url?.protocol !== 'http:') {
      // "GET /": something took the relay for a web server.
      return void res.writeHead(400, { 'content-length': 0 }).end();
    }
    if (url.hostname === RELAY_HOST) return this.answer(session, url, req, res);
    const key = this.key(session.name, url.hostname);
    let agent = this.agents.get(key);
    if (!agent) this.agents.set(key, (agent = new SiteAgent((target) => this.reach(session, target))));
    const out = http.request({
      agent,
      host: url.hostname,
      port: Number(url.port) || 80,
      method: req.method,
      path: (req.url ?? '').replace(/^http:\/\/[^/?#]*/i, '').replace(/^(?!\/)/, '/'),
      headers: withoutHopByHop(req.rawHeaders, /^transfer-encoding$/i),
      setHost: false,
    } as http.RequestOptions);
    out.on('response', (answer) =>
      void orEnd(req.socket, () => {
        answered = true;
        answer.on('error', () => res.destroy());
        // Chromium would take a site's 407 for the relay's own.
        if (answer.statusCode === 407) return void (answer.destroy(), req.socket.destroy());
        // Throws for a status or a character HTTP doesn't have, which a site can still send.
        res.writeHead(answer.statusCode ?? 502, answer.statusMessage, withoutHopByHop(answer.rawHeaders));
        answer.pipe(res);
      }),
    );
    // Nothing of ours in the site's name: the connection drops, and the shell asks why. After its
    // answer it is that one's to fail: a site may send more than it announced.
    let answered = false;
    out.on('error', () => answered || req.socket.destroy());
    res.on('close', () => out.destroy());
    req.pipe(out);
  }

  /**
   * The relay's own address, for the shell alone, which shows the password again in a header a
   * page can't send unasked. Any other request fails as a site that doesn't exist would, so a
   * page can't tell Flecha by it.
   */
  private answer(session: Session, url: URL, req: http.IncomingMessage, res: http.ServerResponse) {
    if (!same(String(req.headers[RELAY_KEY_HEADER]), session.password)) return void req.socket.destroy();
    const host = url.searchParams.get('host') ?? '';
    if (url.pathname === '/circuit') this.newCircuit(session.name, host);
    if (url.pathname === '/identity') {
      this.newIdentity(session.name);
      if (session !== this.normal) this.hooks.renew(session);
    }
    const windows = url.searchParams.get('windows');
    if (windows !== null) this.hooks.seen(session, url.searchParams.get('copy') ?? '', Number(windows));
    this.say(res, { ...this.hooks.describe(session.route), why: this.failures.get(`${session.name}/${host.toLowerCase()}`) } satisfies RelayAnswer);
  }

  private say(res: http.ServerResponse, value: object) {
    const body = JSON.stringify(value);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) }).end(body);
  }
}
