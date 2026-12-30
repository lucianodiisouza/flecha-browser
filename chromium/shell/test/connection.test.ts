/**
 * The relay, the chains and what happens when a piece goes missing, against small proxies made
 * here: nothing leaves this computer, and the keychain isn't touched. Run with `npm test`.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import * as rules from '../../shared/connection.ts';

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
// Short: a socket file's path has to fit in 104 bytes.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
async function load(file: string) {
  const outfile = path.join(dir, `${path.basename(file)}.cjs`);
  await build({ entryPoints: [here(file)], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent' });
  return (await import(pathToFileURL(outfile).href)).default;
}
const { Connection } = await load('../../native-host/connection.ts');
const { clearConfigs, wireguardConfig } = await load('../../native-host/wireproxy.ts');
const { torrc } = await load('../../native-host/tor.ts');
const { windowArguments } = await load('../../native-host/privateWindow.ts');
const { hasProxy, watchMacProxy } = await load('../../native-host/macProxy.ts');

const timeout = 30_000;
/** Private windows are for macOS alone: they need its lsof and ps, and Flecha's app to start. */
const macOnly = process.platform === 'darwin' ? false : 'private windows are for macOS only';
/** Scripts stand in for Tor and wireproxy. */
const notOnWindows = process.platform === 'win32' ? 'Windows can’t start a script as a program' : false;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => unknown) {
  for (const deadline = Date.now() + 15_000; !what(); await wait(20)) if (Date.now() > deadline) throw new Error(`never: ${what}`);
}
const listen = (server: net.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)));

/** A site: says who asked it. */
async function site() {
  const server = http.createServer((req, res) => {
    if (req.url === '/login') return void res.writeHead(407, { 'proxy-authenticate': 'Basic realm="x"' }).end();
    res.setHeader('x-seen', JSON.stringify(req.headers));
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => res.end(`${req.method} ${req.url} ${body}`));
  });
  return { port: await listen(server), close: () => (server.closeAllConnections(), server.close()) };
}

/** A SOCKS5 or HTTP proxy that notes what it is asked for. Every name leads to this computer. */
async function proxy(kind: 'socks5' | 'http', login?: { username: string; password: string }) {
  const asked: string[] = [];
  const clients = new Set<net.Socket>();
  const server = net.createServer((client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client)).on('error', () => client.destroy());
    let held = Buffer.alloc(0);
    let step = 0;
    const go = (host: string, port: number, yes: string | Buffer, no: string | Buffer) => {
      asked.push(`${host}:${port}`);
      client.off('data', take);
      if (host.startsWith('nowhere')) return void client.end(no);
      const far = net.connect(port, '127.0.0.1', () => {
        client.write(yes);
        client.pipe(far).pipe(client);
      });
      far.on('error', () => client.end(no));
      client.on('close', () => far.destroy());
      far.on('close', () => client.destroy());
    };
    const take = (data: Buffer) => {
      held = Buffer.concat([held, data]);
      if (kind === 'http') {
        const end = held.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = held.subarray(0, end).toString();
        const [, host, port] = /^CONNECT (.+):(\d+) /.exec(head)!;
        const auth = /^proxy-authorization: Basic (.+)$/im.exec(head)?.[1];
        if (login && Buffer.from(auth ?? '', 'base64').toString() !== `${login.username}:${login.password}`) return void client.end('HTTP/1.1 407 No\r\n\r\n');
        return go(host, Number(port), 'HTTP/1.1 200 OK\r\n\r\n', 'HTTP/1.1 502 No\r\n\r\n');
      }
      if (step === 0) {
        step = login ? 1 : 2;
        held = held.subarray(2 + held[1]);
        client.write(Buffer.from([5, login ? 2 : 0]));
      } else if (step === 1) {
        const user = held.subarray(2, 2 + held[1]).toString();
        const pass = held.subarray(3 + held[1]).toString();
        const known = user === login!.username && pass === login!.password;
        client.write(Buffer.from([1, known ? 0 : 1]));
        if (!known) return void client.end();
        held = Buffer.alloc(0);
        step = 2;
      } else {
        const named = held[3] === 3;
        const host = named ? held.subarray(5, 5 + held[4]).toString() : [...held.subarray(4, 8)].join('.');
        const port = held.readUInt16BE(named ? 5 + held[4] : 8);
        const answer = (code: number) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
        go(host, port, answer(0), answer(4));
      }
    };
    client.on('data', take);
  });
  const port = await listen(server);
  const close = () => {
    for (const client of clients) client.destroy();
    server.close();
  };
  return { port, asked, close, clients };
}

type Saved = { id: string; kind: string; port: number; username?: string; hasSecret?: boolean; overTor?: boolean };
/** The native host's side running with these settings, and a way to ask its relay for pages as Chromium does. */
async function run(settings: { normal?: string; torThrough?: string; proxies?: Saved[] }, options: { secrets?: Record<string, string>; tor?: string | null; windowPid?: number; round?: number } = {}) {
  const home = fs.mkdtempSync(path.join(dir, 'c'));
  let status: any;
  /** Private windows "opened", as this very process unless told otherwise. */
  const windows: Array<{ port: number; name: string; pid: number; open: boolean; quit(): void }> = [];
  const connection = new Connection({
    round: options.round,
    startWindow: ({ port, name }: { port: number; name: string }, closed: () => void) => {
      const w = { port, name, pid: options.windowPid ?? process.pid, open: true, quit: () => ((w.open = false), closed()) };
      windows.push(w);
      return { get pid() { return w.pid; }, close: w.quit };
    },
    dir: home,
    readSecret: async (name: string) => options.secrets?.[name],
    onStatus: (s: unknown) => (status = s),
    findWireproxy: () => here('./fixtures/fake-wireproxy.mjs'),
    findTor: () => (options.tor === null ? undefined : (options.tor ?? here('./fixtures/fake-tor.mjs'))),
  });
  const clean = rules.cleanConnection({ ...(settings as object), proxies: settings.proxies?.map((p) => ({ host: '127.0.0.1', name: p.id, ...p })) });
  const apply = (next = clean) => connection.apply(rules.planFor(next));
  await apply();
  const auth = (password: string) => `Basic ${Buffer.from(`flecha:${password}`).toString('base64')}`;
  /** An http:// page, from normal windows unless another session's password is given (null: none). */
  const page = (address: string, { as = status.relay.password, headers = {}, method = 'GET', body = '' }: { as?: string | null; headers?: Record<string, string>; method?: string; body?: string } = {}) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const all = { host: new URL(address).host, ...(as ? { 'proxy-authorization': auth(as) } : {}), ...(body ? { 'content-length': String(body.length) } : {}), ...headers };
      const req = http.request({ host: '127.0.0.1', port: status.relay.port, path: address, method, headers: all, agent: false }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode!, body: text, headers: res.headers }));
      });
      req.on('error', reject);
      req.end(body);
    });
  /** What https:// uses: a tunnel. Resolves with its status and stream. */
  const tunnel = (to: string, as = status.relay.password) =>
    new Promise<{ status: number; socket: net.Socket }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: status.relay.port, method: 'CONNECT', path: to, headers: { 'proxy-authorization': auth(as) }, agent: false });
      req.on('connect', (res, socket) => resolve({ status: res.statusCode!, socket: socket as net.Socket })).on('error', reject);
      req.end();
    });
  /** Asks the relay itself, as the shell does. */
  const ask = async (path: string, as = status.relay.password) => JSON.parse((await page(`http://${rules.RELAY_HOST}${path}`, { as, headers: { [rules.RELAY_KEY_HEADER]: as } })).body);
  const why = async (host: string) => (await ask(`/why?host=${host}`)).why;
  /** Asks for what a window's shell gets. */
  const claim = (name: string) => page(`http://${rules.RELAY_HOST}/claim?window=${name}`, { as: null });
  /** What it would get, for a test about something else than how it does: that takes macOS. */
  const passwordOf = (name: string): string => (connection as any).relay.sessions.get(name).password;
  /** What the fake Tor was asked for: login and destination. */
  const torAsked = () => {
    try {
      return fs.readFileSync(path.join(home, 'tor/requests.log'), 'utf8').trim().split('\n').map((l) => l.split(' ') as [string, string]);
    } catch {
      return [];
    }
  };
  return { connection, apply, clean, page, tunnel, ask, claim, passwordOf, windows, why, torAsked, home, status: () => status, stop: () => connection.stop() };
}

const ONION = `${'a'.repeat(56)}.onion`;

// ---- the relay ---------------------------------------------------------------------------

test('a SOCKS5 proxy with a login: pages, tunnels, and names looked up at the far end', { timeout }, async () => {
  const web = await site();
  const socks = await proxy('socks5', { username: 'me', password: 'pässword' });
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port, username: 'me', hasSecret: true }] }, { secrets: { 'proxy vpn': 'pässword' } });
  try {
    const res = await c.page(`http://name.example:${web.port}/a?b=1`, { headers: { cookie: 'x=1' } });
    assert.equal(res.body, 'GET /a?b=1 ');
    const seen = JSON.parse(String(res.headers['x-seen']));
    assert.equal(seen.cookie, 'x=1');
    assert.equal(seen['proxy-authorization'], undefined, 'the relay’s password stays here');
    assert.equal((await c.page(`http://name.example:${web.port}/p`, { method: 'POST', body: 'hello' })).body, 'POST /p hello');
    const { status, socket } = await c.tunnel(`other.example:${web.port}`);
    assert.equal(status, 200);
    socket.write('GET /t HTTP/1.1\r\nHost: other.example\r\nConnection: close\r\n\r\n');
    const chunks: Buffer[] = [];
    for await (const d of socket) chunks.push(d as Buffer);
    assert.match(Buffer.concat(chunks).toString(), /GET \/t/);
    // By name: this computer's DNS wasn't asked for either.
    assert.deepEqual(new Set(socks.asked), new Set([`name.example:${web.port}`, `other.example:${web.port}`]));
    assert.deepEqual(c.status().problems, {});
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

test('this computer’s own addresses go to no proxy, which would open its own', { timeout }, async () => {
  const web = await site();
  const socks = await proxy('socks5');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port }] });
  try {
    for (const host of ['localhost', 'localhost.', 'app.localhost', '127.0.0.1', '127.9.9.9', '[::1]']) {
      await assert.rejects(c.page(`http://${host}:${web.port}/`), host);
      assert.equal((await c.tunnel(`${host}:${web.port}`)).status, 502, host);
    }
    assert.deepEqual(socks.asked, []);
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

test('an HTTP proxy with a login', { timeout }, async () => {
  const web = await site();
  const far = await proxy('http', { username: 'u', password: 'p:q' });
  const c = await run({ normal: 'h', proxies: [{ id: 'h', kind: 'http', port: far.port, username: 'u', hasSecret: true }] }, { secrets: { 'proxy h': 'p:q' } });
  try {
    assert.equal((await c.page(`http://name.example:${web.port}/`)).body, 'GET / ');
    assert.deepEqual(far.asked, [`name.example:${web.port}`]);
  } finally {
    c.stop(), far.close(), web.close();
  }
});

test('a refused login is said, and the page fails', { timeout }, async () => {
  const web = await site();
  const socks = await proxy('socks5', { username: 'me', password: 'right' });
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port, username: 'me', hasSecret: true }] }, { secrets: { 'proxy vpn': 'wrong' } });
  try {
    // Before any page asks.
    await until(() => c.status().problems.vpn);
    assert.match(c.status().problems.vpn, /refused the username or password/);
    await assert.rejects(c.page(`http://name.example:${web.port}/`));
    assert.equal((await c.tunnel(`name.example:${web.port}`)).status, 502);
    assert.deepEqual(socks.asked, []);
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

test('other programs, and pages, get nothing from the relay', { timeout }, async () => {
  const web = await site();
  const socks = await proxy('socks5');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port }] });
  try {
    const address = `http://name.example:${web.port}/`;
    assert.equal((await c.page(address, { as: null })).status, 407);
    assert.equal((await c.page(address, { as: 'guess' })).status, 407);
    // The relay's own address without the shell's header: as if it didn't exist.
    await assert.rejects(c.page(`http://${rules.RELAY_HOST}/`));
    // Taken for a web server (a page in another browser trying ports).
    const plain = await new Promise<number>((resolve) => http.get({ host: '127.0.0.1', port: c.status().relay.port, path: '/', agent: false }, (res) => (res.resume(), resolve(res.statusCode!))));
    assert.equal(plain, 407);
    // A site's 407 isn't passed on: Chromium would answer it with the relay's password.
    await assert.rejects(c.page(`http://name.example:${web.port}/login`));
    assert.deepEqual(socks.asked, [`name.example:${web.port}`]);
    // Nor does anyone on the network this computer is in: it listens at none of its addresses there.
    const others = Object.values(os.networkInterfaces()).flatMap((all) => all ?? []).filter(({ internal, family }) => !internal && family === 'IPv4');
    for (const { address: host } of others) {
      const answers = await new Promise<boolean>((resolve) => {
        const socket = net.connect({ host, port: c.status().relay.port, timeout: 1000 }, () => (socket.destroy(), resolve(true)));
        socket.on('error', () => resolve(false)).on('timeout', () => (socket.destroy(), resolve(false)));
      });
      assert.equal(answers, false, host);
    }
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

test('a route that is direct never leaves through the relay', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const c = await run({ normal: 'direct' });
  try {
    // There for a private window alone.
    await c.connection.openWindow({ route: 'tor' });
    await until(() => c.status().tor.state === 'on');
    await assert.rejects(c.page(`http://name.example:${web.port}/`));
    assert.equal((await c.tunnel(`127.0.0.1:${web.port}`)).status, 502);
    assert.match(await c.why('name.example'), /aren’t set to go through/);
    assert.deepEqual(c.torAsked(), []);
  } finally {
    c.stop(), web.close();
  }
});

// ---- Tor ----------------------------------------------------------------------------------

test('through Tor, each site and each kind of window has its own circuit', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const c = await run({ normal: 'tor' });
  try {
    await until(() => c.status().tor.state === 'on');
    await c.connection.openWindow({ route: 'tor' });
    const own = c.passwordOf(c.windows[0].name);
    const get = (host: string, as?: string) => c.page(`http://${host}:${web.port}/`, { as });
    await get('www.one.example'), await get('cdn.one.example'), await get('two.example'), await get('www.one.example', own);
    const [www, cdn, two, window] = c.torAsked().map(([login]) => login);
    assert.equal(www, cdn, 'one site, one circuit');
    assert.equal(new Set([www, two, window]).size, 3);
    await c.ask('/circuit?host=www.one.example');
    await get('one.example'), await get('two.example');
    assert.notEqual(c.torAsked()[4][0], www, 'a new circuit for this site');
    // Its connection is kept, as the circuit is still the same.
    assert.equal(c.torAsked().filter(([login]) => login === two).length, 1);
    await c.ask('/identity');
    await get('two.example'), await get('www.one.example', own);
    assert.notEqual(c.torAsked().at(-1)![0], two, 'a new identity changes them all');
    assert.equal(c.torAsked().filter(([login]) => login === window).length, 1, 'the private window keeps its own');
  } finally {
    c.stop(), web.close();
  }
});

test('a private window gets what it was opened for, and its password, once', { timeout, skip: macOnly }, async () => {
  const c = await run({ normal: 'direct' });
  try {
    await c.connection.openWindow({ route: 'tor', url: 'http://a.example/', preferences: { searchEngine: 'kagi' } });
    const [{ name }] = c.windows;
    assert.equal((await c.claim('guess')).status, 407);
    const password = c.passwordOf(name);
    assert.deepEqual(JSON.parse((await c.claim(name)).body), { password, url: 'http://a.example/', preferences: { searchEngine: 'kagi' } });
    assert.equal((await c.claim(name)).status, 407, 'only once');
  } finally {
    c.stop();
  }
});

test('a private window: New Identity replaces it, and closing it ends its session', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const c = await run({ normal: 'direct' });
  try {
    await c.connection.openWindow({ route: 'tor', url: 'http://a.example/' });
    const [first] = c.windows;
    assert.equal(first.port, c.status().relay.port);
    const got = { password: c.passwordOf(first.name) };
    await until(() => c.status().tor.state === 'on');
    assert.deepEqual(await c.ask('/', got.password), { route: 'tor', way: 'Tor', tor: true, exit: 'tor', state: 'ready' });
    assert.equal((await c.page(`http://name.example:${web.port}/`, { as: got.password })).status, 200);
    // Normal windows stay as they are: direct, so not through here.
    await assert.rejects(c.page(`http://name.example:${web.port}/`));

    await c.ask('/identity', got.password).catch(() => undefined);
    await until(() => c.windows.length === 2 && !first.open);
    // Not on the page the first was opened for.
    assert.equal((c.connection as any).windows.get(c.windows[1].name).options.url, undefined);
    const second = { password: c.passwordOf(c.windows[1].name) };
    assert.equal((await c.page(`http://name.example:${web.port}/`, { as: got.password })).status, 407, 'the old one is out');
    await c.page(`http://name.example:${web.port}/`, { as: second.password });
    const logins = c.torAsked().map(([login]) => login);
    assert.notEqual(logins.at(-1), logins[0]);
    // The relay outlives the settings while a window needs it, and not longer.
    c.windows[1].quit();
    await until(() => !c.status().relay);
    await assert.rejects(c.page(`http://name.example:${web.port}/`, { as: second.password }));
  } finally {
    c.stop(), web.close();
  }
});

test('only the private window’s own program gets its password', { timeout, skip: macOnly }, async () => {
  // Some other program of the same user: this process, while the window is another one.
  const stranger = spawn('/bin/sleep', ['20']);
  const c = await run({ normal: 'direct' }, { windowPid: stranger.pid });
  const own = await run({ normal: 'direct' });
  try {
    await c.connection.openWindow({ route: 'tor' });
    assert.equal((await c.claim(c.windows[0].name)).status, 407);
    // Asked by someone else, it is still there for the window itself.
    c.windows[0].pid = process.pid;
    assert.equal((await c.claim(c.windows[0].name)).status, 200);
    await own.connection.openWindow({ route: 'tor' });
    const asked = `require('node:http').get({host:'127.0.0.1',port:${own.status().relay.port},path:'http://${rules.RELAY_HOST}/claim?window=${own.windows[0].name}',headers:{host:'${rules.RELAY_HOST}'}},r=>{let t='';r.on('data',d=>t+=d).on('end',()=>console.log(r.statusCode,Object.keys(JSON.parse(t||'{}')).join()))})`;
    // A program the window started: Chromium's network process is one.
    assert.equal((await promisify(execFile)(process.execPath, ['-e', asked])).stdout.trim(), '200 password');
  } finally {
    stranger.kill(), c.stop(), own.stop();
  }
});

test('Tor stays for a private window, and goes with the last one that needs it', { timeout, skip: notOnWindows }, async () => {
  const c = await run({ normal: 'direct' });
  try {
    assert.equal(c.status().relay, undefined);
    await c.connection.openWindow({ route: 'tor' });
    await until(() => c.status().tor.state === 'on');
    assert.equal(c.status().windows, 1);
    await c.apply();
    assert.equal(c.status().tor.state, 'on');
    c.windows[0].quit();
    await until(() => c.status().tor.state === 'off');
    assert.equal(c.status().windows, undefined);
  } finally {
    c.stop();
  }
});

test('a private window whose last window closed ends, with its Tor; one that is quiet for long, too', { timeout, skip: notOnWindows }, async () => {
  const c = await run({ normal: 'direct' }, { round: 30 });
  const open = async () => {
    await c.connection.openWindow({ route: 'tor' });
    const w = c.windows.at(-1)!;
    return { w, password: c.passwordOf(w.name) };
  };
  try {
    const { w, password } = await open();
    const say = (windows: number, copy: string) => c.ask(`/?windows=${windows}&copy=${copy}`, password);
    // The regular copy of its shell never has one, and doesn't count.
    await say(0, 'normal');
    for (let i = 0; i < 15; i++) await say(1, 'private'), await wait(30);
    assert.equal(w.open, true);
    // A normal window opened in it is still a window.
    await say(1, 'normal');
    await say(0, 'private');
    await wait(100);
    assert.equal(w.open, true);
    await say(0, 'normal');
    await until(() => !w.open);
    await until(() => c.status().tor.state === 'off');
    // Its last window took the shell with it before it could say so.
    const second = await open();
    await c.ask('/?windows=1&copy=private', second.password);
    await until(() => !second.w.open);
    // Many words at once are one sign of life, not many: windows of its regular copy that close together.
    const third = await open();
    await c.ask('/?windows=1&copy=private', third.password);
    for (let i = 0; i < 12; i++) await c.ask(`/?windows=${11 - i}&copy=normal`, third.password).catch(() => undefined);
    assert.equal(third.w.open, true);
    // The incognito copy silent while the regular one goes on: gone.
    for (let i = 0; i < 40 && third.w.open; i++) await c.ask('/?windows=0&copy=normal', third.password).catch(() => undefined), await wait(20);
    assert.equal(third.w.open, false);
    // Its shell never came at all.
    const { w: last } = await open();
    await until(() => !last.open);
  } finally {
    c.stop();
  }
});

test('one site a proxy hangs up on isn’t the proxy’s fault', { timeout }, async () => {
  const web = await site();
  // Lets everyone in, and hangs up when asked for one site.
  const picky = net.createServer((client) => {
    client.on('error', () => undefined).once('data', () => {
      client.write(Buffer.from([5, 0]));
      client.once('data', (d) => {
        if (d.toString('latin1').includes('bad.example')) return void client.end();
        const far = net.connect(web.port, '127.0.0.1', () => (client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])), client.pipe(far).pipe(client)));
      });
    });
  });
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: await listen(picky) }] });
  try {
    await assert.rejects(c.page(`http://bad.example:${web.port}/`));
    assert.deepEqual(c.status().problems, {});
    assert.match(await c.why('bad.example'), /hung up/);
    assert.equal((await c.page(`http://good.example:${web.port}/`)).status, 200);
  } finally {
    c.stop(), picky.close(), web.close();
  }
});

test('a site that sends more than it announced still opens', { timeout }, async () => {
  const chatty = net.createServer((client) => client.on('error', () => undefined).once('data', () => client.end('HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nhi and more')));
  const socks = await proxy('socks5');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port }] });
  try {
    const answer = await c.page(`http://chatty.example:${await listen(chatty)}/`);
    assert.deepEqual([answer.status, answer.body], [200, 'hi']);
  } finally {
    c.stop(), socks.close(), chatty.close();
  }
});

test('a folder that can’t be cleared doesn’t keep the others', { timeout }, async () => {
  const { clearLeftovers } = await load('../../native-host/privateWindow.ts');
  const old = new Date(Date.now() - 600_000);
  const [stuck, free] = ['flecha-private-000000', 'flecha-private-zzzzzz'].map((name) => path.join(os.tmpdir(), name));
  fs.mkdirSync(path.join(stuck, 'locked'), { recursive: true });
  fs.writeFileSync(path.join(stuck, 'locked', 'x'), '');
  fs.chmodSync(path.join(stuck, 'locked'), 0o500);
  fs.mkdirSync(free, { recursive: true });
  for (const folder of [stuck, free]) fs.utimesSync(folder, old, old);
  try {
    clearLeftovers();
    assert.equal(fs.existsSync(free), false);
  } finally {
    // On Windows nothing kept it from going.
    if (fs.existsSync(stuck)) fs.chmodSync(path.join(stuck, 'locked'), 0o700);
    fs.rmSync(stuck, { recursive: true, force: true });
    fs.rmSync(free, { recursive: true, force: true });
  }
});

test('a new circuit cuts what the site has open', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const c = await run({ normal: 'tor' });
  try {
    await until(() => c.status().tor.state === 'on');
    const one = await c.tunnel(`one.example:${web.port}`);
    const two = await c.tunnel(`two.example:${web.port}`);
    one.socket.on('error', () => undefined);
    await c.ask('/circuit?host=one.example');
    await until(() => one.socket.destroyed || one.socket.readableEnded || one.socket.closed);
    assert.equal(two.socket.destroyed, false);
    two.socket.destroy();
  } finally {
    c.stop(), web.close();
  }
});

test('onion sites go through Tor alone, and only from windows that go through it', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const socks = await proxy('socks5');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port }] });
  try {
    await c.connection.openWindow({ route: 'tor' });
    const as = c.passwordOf(c.windows[0].name);
    await until(() => c.status().tor.state === 'on');
    assert.equal((await c.page(`http://${ONION}:${web.port}/`, { as })).status, 200);
    // Tor says what is wrong with an onion site.
    await assert.rejects(c.page(`http://gone.onion:${web.port}/`, { as }));
    assert.match((await c.ask('/why?host=gone.onion', as)).why, /can’t be found/);
    // Although Tor is there: refused, and not sent to the proxy.
    await assert.rejects(c.page(`http://${ONION}:${web.port}/`));
    assert.match(await c.why(ONION), /only where everything goes through Tor/);
    assert.deepEqual(socks.asked, []);
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

test('no Tor on this computer: said, and pages fail', { timeout }, async () => {
  const web = await site();
  const c = await run({ normal: 'tor' }, { tor: null });
  try {
    assert.equal(c.status().tor.state, 'missing');
    await assert.rejects(c.page(`http://name.example:${web.port}/`));
  } finally {
    c.stop(), web.close();
  }
});

test('Tor keeps to itself: no port 9050, nothing of the login on its command line', () => {
  const lines = torrc('/a "b"/tor', '/a "b"/tor/socks', { port: 1234, username: 'u', password: 'secret' });
  assert.match(lines, /^DataDirectory "\/a \\"b\\"\/tor"$/m);
  assert.match(lines, /^SocksPort unix:"\/a \\"b\\"\/tor\/socks" .*IsolateSOCKSAuth/m);
  assert.match(lines, /^Socks5Proxy 127\.0\.0\.1:1234$/m);
  assert.match(torrc('/a', undefined), /^SocksPort 127\.0\.0\.1:auto /m);
  assert.doesNotMatch(lines, /9050/);
});

// ---- chains ---------------------------------------------------------------------------------

test('Tor over VPN: Tor itself goes through the proxy', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const socks = await proxy('socks5', { username: 'me', password: 'pw' });
  const c = await run({ normal: 'tor', torThrough: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port, username: 'me', hasSecret: true }] }, { secrets: { 'proxy vpn': 'pw' } });
  try {
    await until(() => c.status().tor.state === 'on');
    assert.equal((await c.page(`http://name.example:${web.port}/`)).status, 200);
    assert.deepEqual(c.torAsked().map(([, to]) => to), [`name.example:${web.port}`]);
    // The proxy sees where Tor goes (an address), not the site's name.
    assert.deepEqual(socks.asked, [`127.0.0.1:${web.port}`]);
    // Without the proxy there is no way: not Tor alone, not direct.
    socks.close();
    await assert.rejects(c.page(`http://another.example:${web.port}/`));
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

test('VPN over Tor: the proxy is reached through Tor, and sees the site', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const far = await proxy('http');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'http', port: far.port, overTor: true }] });
  try {
    await until(() => c.status().tor.state === 'on');
    assert.equal((await c.page(`http://name.example:${web.port}/`)).status, 200);
    assert.deepEqual(c.torAsked().map(([, to]) => to), [`127.0.0.1:${far.port}`]);
    assert.deepEqual(far.asked, [`name.example:${web.port}`]);
    assert.equal(JSON.parse((await c.page(`http://${rules.RELAY_HOST}/`, { headers: { [rules.RELAY_KEY_HEADER]: c.status().relay.password } })).body).exit, 'proxy');
    // An onion site isn't the proxy's business.
    await c.page(`http://${ONION}:${web.port}/`);
    assert.equal(c.torAsked().at(-1)![1], `${ONION}:${web.port}`);
    assert.equal(far.asked.length, 1);
    far.close();
    await assert.rejects(c.page(`http://another.example:${web.port}/`));
    assert.match(c.status().problems.vpn, /through Tor/);
  } finally {
    c.stop(), far.close(), web.close();
  }
});

// ---- when a piece goes missing -----------------------------------------------------------------

test('the proxy goes away: open connections end, pages fail, and work again with it', { timeout }, async () => {
  const web = await site();
  const socks = await proxy('socks5');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port }] });
  try {
    const { socket } = await c.tunnel(`name.example:${web.port}`);
    socket.on('error', () => undefined);
    socks.close();
    await until(() => socket.closed || socket.readableEnded);
    await assert.rejects(c.page(`http://name.example:${web.port}/`));
    assert.match(c.status().problems.vpn, /can’t be reached/);
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

test('Tor is killed: pages fail until Flecha’s own is back', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const c = await run({ normal: 'tor' });
  try {
    await until(() => c.status().tor.state === 'on');
    const { socket } = await c.tunnel(`name.example:${web.port}`);
    socket.on('error', () => undefined);
    (c.connection as any).tor.process.kill('SIGKILL');
    await until(() => c.status().tor.state !== 'on');
    await until(() => socket.closed || socket.readableEnded);
    await assert.rejects(c.page(`http://name.example:${web.port}/`));
    await until(() => c.status().tor.state === 'on');
    assert.equal((await c.page(`http://name.example:${web.port}/`)).status, 200);
  } finally {
    c.stop(), web.close();
  }
});

test('choosing another way cuts what is open along the old one', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const socks = await proxy('socks5');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port }] });
  try {
    await c.connection.openWindow({ route: 'tor' });
    await until(() => c.status().tor.state === 'on');
    const window = c.passwordOf(c.windows[0].name);
    const normal = await c.tunnel(`name.example:${web.port}`);
    const other = await c.tunnel(`name.example:${web.port}`, window);
    normal.socket.on('error', () => undefined);
    await c.apply({ ...c.clean, normal: 'tor' });
    await until(() => normal.socket.closed || normal.socket.readableEnded);
    assert.equal(other.socket.closed, false);
    other.socket.destroy();
    c.windows[0].quit();
    // Everything direct again: the relay is gone, and its port with it.
    const { port } = c.status().relay;
    await c.apply(rules.cleanConnection({}));
    assert.equal(c.status().relay, undefined);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  } finally {
    c.stop(), socks.close(), web.close();
  }
});

// ---- WireGuard and HTTPS proxies -----------------------------------------------------------------

const WIREGUARD = '[Interface]\nPrivateKey = abc=\nDNS = 10.0.0.1\n[Peer]\nPublicKey = def=\nEndpoint = vpn.example:51820\n';

test('WireGuard, alone and with Tor through it; its file doesn’t stay on disk', { timeout, skip: notOnWindows }, async () => {
  const web = await site();
  const wireguard = { id: 'wg', kind: 'wireguard', port: 0, hasSecret: true };
  const c = await run({ normal: 'wg', torThrough: 'wg', proxies: [wireguard] }, { secrets: { 'proxy wg': WIREGUARD } });
  try {
    assert.equal((await c.page(`http://name.example:${web.port}/`)).status, 200);
    assert.deepEqual(fs.readdirSync(c.home).filter((f) => f.endsWith('.conf')), []);
    await c.connection.openWindow({ route: 'tor' });
    await until(() => c.status().tor.state === 'on');
    assert.deepEqual(c.status().problems, {});
    // It ends with its last use, and the page after that fails.
    const tunnel = await (c.connection as any).tunnels.get('wg');
    await c.apply({ ...c.clean, normal: 'tor', torThrough: undefined });
    const gone = () => new Promise<boolean>((resolve) => net.connect(tunnel.port, '127.0.0.1').on('connect', () => resolve(false)).on('error', () => resolve(true)));
    for (const deadline = Date.now() + 5000; !(await gone()); await wait(50)) assert.ok(Date.now() < deadline, 'wireproxy went on running');
  } finally {
    c.stop(), web.close();
  }
});

test('an HTTPS proxy has to prove who it is', { timeout }, async () => {
  const [key, cert] = [path.join(dir, 'k.pem'), path.join(dir, 'c.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  const asked: string[] = [];
  const server = tls.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (client) => client.on('error', () => undefined).on('data', (d) => asked.push(String(d))));
  server.on('tlsClientError', () => undefined);
  const port = await listen(server);
  const c = await run({ normal: 'h', proxies: [{ id: 'h', kind: 'https', port }] });
  try {
    await assert.rejects(c.page('http://name.example/'));
    assert.match(c.status().problems.h, /certificate can’t be trusted/);
    assert.deepEqual(asked, []);
  } finally {
    c.stop(), server.close();
  }
});

// ---- what a site or this computer may do -----------------------------------------------------------

test('a malformed answer from a site fails its page and nothing else', { timeout }, async () => {
  const answers = ['HTTP/1.1 099 x\r\n\r\n', 'HTTP/1.1 200 a\x01b\r\n\r\n', 'HTTP/1.1 200 OK\r\nx: a\x01b\r\n\r\n', 'HTTP/1.1 101 Switching\r\nUpgrade: x\r\nConnection: upgrade\r\n\r\n', 'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 999 x\r\n\r\nhi', 'garbage', ''];
  let next = '';
  const odd = net.createServer((client) => client.on('error', () => undefined).once('data', () => client.end(Buffer.from(next, 'latin1'))));
  const port = await listen(odd);
  const web = await site();
  const socks = await proxy('socks5');
  const c = await run({ normal: 'vpn', proxies: [{ id: 'vpn', kind: 'socks5', port: socks.port }] });
  const crashes: unknown[] = [];
  const crash = (err: unknown) => crashes.push(err);
  process.on('uncaughtException', crash).on('unhandledRejection', crash);
  try {
    for (next of answers) await Promise.race([c.page(`http://odd${answers.indexOf(next)}.example:${port}/`).catch(() => undefined), wait(1000)]);
    // Requests no browser makes.
    for (const raw of ['CONNECT x HTTP/1.1\r\n\r\n', 'GET http://[::1 HTTP/1.1\r\nHost: x\r\n\r\n', 'GET http://a b/ HTTP/1.1\r\n\r\n', '\x00\x01\x02']) {
      await new Promise<void>((resolve) => net.connect(c.status().relay.port, '127.0.0.1', function (this: net.Socket) { this.end(raw); }).on('error', () => resolve()).on('close', () => resolve()).resume());
    }
    assert.deepEqual(crashes, []);
    assert.equal((await c.page(`http://name.example:${web.port}/`)).status, 200);
  } finally {
    process.off('uncaughtException', crash).off('unhandledRejection', crash);
    c.stop(), socks.close(), web.close(), odd.close();
  }
});

test('a private window and its folder go with the native host, even one that is killed', { timeout, skip: macOnly }, async () => {
  const fake = path.join(dir, 'Flecha');
  // Takes its time to quit, and writes to its folder until it has.
  fs.writeFileSync(fake, '#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="${a#--user-data-dir=}";; esac; done\ntrap "sleep 1; exit" TERM\necho $$ > "$d/pid"\nwhile :; do echo x >> "$d/log"; sleep 0.1; done\n', { mode: 0o755 });
  const host = path.join(dir, 'host.cjs');
  fs.writeFileSync(host, `const { startWindow } = require(${JSON.stringify(path.join(dir, 'privateWindow.ts.cjs'))}); startWindow({ port: 1, name: 'window-1' }, () => {}); setInterval(() => {}, 1000);`);
  const folders = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('flecha-private-'));
  for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
    const before = folders();
    const child = spawn(process.execPath, [host], { env: { ...process.env, FLECHA_APP: fake }, stdio: 'ignore' });
    await until(() => folders().some((f) => !before.includes(f) && fs.existsSync(path.join(os.tmpdir(), f, 'pid'))));
    const [mine] = folders().filter((f) => !before.includes(f));
    const pid = Number(fs.readFileSync(path.join(os.tmpdir(), mine, 'pid'), 'utf8'));
    try {
      child.kill(signal);
      await until(() => !folders().includes(mine));
      assert.throws(() => process.kill(pid, 0), `${signal}: the window went on`);
    } catch (err) {
      execFileSync('/bin/kill', ['-9', String(pid)]);
      throw err;
    }
  }
});

// ---- the rest -----------------------------------------------------------------------------------

test('a WireGuard file keeps only what a tunnel needs', () => {
  const file = '[Interface]\nPrivateKey = abc= # mine\nAddress = 10.0.0.2/32\nDNS = 10.0.0.1\nPostUp = rm -rf /\n\n[Peer]\nPublicKey = def=\nAllowedIPs = 0.0.0.0/0\nEndpoint = vpn.example:51820\n\n[Socks5]\nBindAddress = 0.0.0.0:1080\n';
  assert.equal(
    wireguardConfig(file),
    '[Interface]\nPrivateKey = abc=\nAddress = 10.0.0.2/32\nDNS = 10.0.0.1\n[Peer]\nPublicKey = def=\nAllowedIPs = 0.0.0.0/0\nEndpoint = vpn.example:51820',
  );
  assert.throws(() => wireguardConfig(file.replace(/DNS.*\n/, '')), /no DNS line/);
  assert.throws(() => wireguardConfig('hello'), /isn’t a WireGuard/);
});

test('a VPN’s key left on disk by a host that was killed goes, and nothing else does', () => {
  const folder = fs.mkdtempSync(path.join(dir, 'left-'));
  const old = new Date(Date.now() - 120_000);
  const put = (name: string, time?: Date) => (fs.writeFileSync(path.join(folder, name), 'x'), time && fs.utimesSync(path.join(folder, name), time, time));
  put('wireguard-0123456789abcdef.conf', old);
  // Another Flecha's, starting now.
  put('wireguard-fedcba9876543210.conf');
  for (const name of ['wireguard-home.conf', 'wireguard-0123456789abcdef.conf.bak', 'mine.conf']) put(name, old);
  clearConfigs(folder);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['mine.conf', 'wireguard-0123456789abcdef.conf.bak', 'wireguard-fedcba9876543210.conf', 'wireguard-home.conf']);
  clearConfigs(path.join(folder, 'not-there'));
});

test('a private window is told its proxy, and nothing else to go by', () => {
  const args: string[] = windowArguments({ port: 5555, name: 'window-1', dir: '/tmp/x', shellDir: '/a b/dist' });
  assert.ok(args.includes('--proxy-server=http://127.0.0.1:5555'));
  assert.ok(args.includes('--user-data-dir=/tmp/x') && args.includes('--incognito') && args.includes('--flecha-shell-dir=/a b/dist'));
  assert.ok(args.some((a) => a.startsWith('--host-resolver-rules=MAP * ~NOTFOUND')));
  // An extension's proxy would beat this one.
  assert.ok(args.includes('--disable-extensions'));
  assert.equal(args[args.indexOf('-AppleLanguages') + 1], '<array><string>en-US</string></array>');
  assert.ok(!args.join().includes('no-proxy'));
  // This computer's own addresses too, which Chromium otherwise sends past any proxy.
  assert.ok(args.includes(`--proxy-bypass-list=${rules.WINDOW_HOST},<-loopback>`));
  assert.deepEqual(args.slice(-2), ['-SUEnableAutomaticChecks', `http://${rules.WINDOW_HOST}/#window-1`]);
});

test('macOS’s own proxy is asked for only where there is a Tor, and told as it changes', { timeout }, async () => {
  const plan = { ...rules.planFor(rules.cleanConnection(undefined)), watchMacProxy: true };
  const said: unknown[] = [];
  let says: ((set: boolean) => void) | undefined;
  let watched = 0;
  const make = (findTor: () => string | undefined) =>
    new Connection({ dir, readSecret: async () => undefined, onStatus: (status: any) => said.push(status.macProxy), findTor, watchMacProxy: async (tell: typeof says) => (watched++, (says = tell)!(false), () => void watched--) });
  const without = make(() => undefined);
  await without.apply(plan);
  assert.deepEqual([said.at(-1), watched], [null, 0]);
  await without.stop();
  const c = make(() => '/a/tor');
  await c.apply({ ...plan, watchMacProxy: undefined });
  assert.deepEqual([said.at(-1), watched], [undefined, 0], 'not asked for');
  await c.apply(plan);
  await c.apply(plan);
  assert.deepEqual([said.at(-1), watched], [false, 1]);
  says!(true);
  assert.equal(said.at(-1), true);
  await c.stop();
  assert.equal(watched, 0);
});

test('whether macOS has a proxy set, as scutil says it', () => {
  const said = (lines: string) => `<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n  }\n  FTPPassive : 1\n${lines}}\n`;
  for (const [lines, set] of [['', false], ['  HTTPEnable : 0\n', false], ['  HTTPEnable : 1\n  HTTPPort : 8080\n', true], ['  SOCKSEnable : 1\n', true], ['  ProxyAutoConfigEnable : 1\n', true], ['  __SCOPED__ : <dictionary> {\n    utun4 : <dictionary> {\n      HTTPSEnable : 1\n    }\n  }\n', true]] as const)
    assert.equal(hasProxy(said(lines)), set, lines);
});

test('it is looked at again as soon as macOS says that it changed', { timeout, skip: macOnly }, async () => {
  const said: boolean[] = [];
  // A signal of our own: the computer's settings aren't touched.
  const signal = `dev.oprimo.flecha.test.${process.pid}`;
  const stop = await watchMacProxy((set: boolean) => said.push(set), signal);
  assert.equal(said.length, 1);
  for (const times of [2, 3]) {
    // The wait before it has to have begun.
    await wait(500);
    await promisify(execFile)('/usr/bin/notifyutil', ['-p', signal]);
    await until(() => said.length === times);
  }
  stop();
});
