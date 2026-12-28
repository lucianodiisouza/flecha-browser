/**
 * The native host's side of Tailscale, against stand-ins for `tailscale` and `tailscaled`
 * (fixtures/fake-tailscale*.mjs): nothing leaves this computer, and its own Tailscale isn't
 * asked. Run with `npm test`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { cleanConnection, planFor } from '../../shared/connection.ts';
import { statusJson } from './fixtures/tailnet.ts';

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
// Short: a socket file's path has to fit in 104 bytes.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
async function load(file: string) {
  const outfile = path.join(dir, `${path.basename(file)}.cjs`);
  await build({ entryPoints: [here(file)], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent' });
  return (await import(pathToFileURL(outfile).href)).default;
}
const { Connection } = await load('../../native-host/connection.ts');
const { readTailscale } = await load('../../native-host/tailscale.ts');

const options = { timeout: 60_000, skip: process.platform === 'win32' ? 'Windows can’t start a script as a program' : false };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => unknown) {
  for (const deadline = Date.now() + 25_000; !what(); await wait(20)) if (Date.now() > deadline) throw new Error(`never: ${what}`);
}
const fakes = { tailscale: here('./fixtures/fake-tailscale.mjs'), tailscaled: here('./fixtures/fake-tailscaled.mjs') };
/** A Mac with a proxy of its own set would, rightly, not run a second Tailscale; so the tests can't on one. */
const programs = (own = true) => () => ({ tailscale: [fakes.tailscale], own: own ? fakes : undefined });

async function site(says = 'the nas') {
  const server = http.createServer((_, res) => res.end(says));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as net.AddressInfo).port, close: () => (server.closeAllConnections(), server.close()) };
}

type Plan = { way: 'mac' | 'own'; addresses: string[]; wanted: boolean; relay: boolean };
function host(more: object = {}) {
  const home = fs.mkdtempSync(path.join(dir, 'h'));
  let status: any;
  const windows: string[] = [];
  const connection = new Connection({ dir: home, readSecret: async () => undefined, onStatus: (s: unknown) => (status = s), findTor: () => undefined, findWireproxy: () => undefined, findTailscale: programs(), lingers: 100, startWindow: ({ name }: { name: string }, closed: () => void) => (windows.push(name), { pid: process.pid, close: closed }), ...more });
  const apply = (tailscale: Plan | undefined, settings: object = {}) => connection.apply({ ...planFor(cleanConnection(settings)), tailscale });
  /** What a page gets, as Chromium asks the relay for it. */
  const page = (address: string, password = status.relay.password) =>
    new Promise<string>((resolve, reject) => {
      const headers = { host: new URL(address).host, 'proxy-authorization': `Basic ${Buffer.from(`flecha:${password}`).toString('base64')}` };
      http.get({ host: '127.0.0.1', port: status.relay.port, path: address, headers, agent: false }, (res) => {
        let text = '';
        res.on('data', (data) => (text += data)).on('end', () => resolve(text));
      }).on('error', reject);
    });
  const state = path.join(home, 'tailscale');
  const running = () => {
    try {
      return process.kill(Number(fs.readFileSync(path.join(state, 'pid'), 'utf8')), 0);
    } catch {
      return false;
    }
  };
  return { connection, apply, page, home, state, running, windows, get status() { return status; }, stop: () => connection.stop() };
}
const OWN: Plan = { way: 'own', addresses: [], wanted: true, relay: true };
const REST: Plan = { ...OWN, wanted: false, relay: false };

test('the computer’s Tailscale is only asked how it is; one that isn’t running, or there, is said', options, async () => {
  const file = path.join(dir, 'status.json');
  fs.writeFileSync(file, statusJson());
  process.env.FAKE_TAILSCALE_STATUS = file;
  const on = await readTailscale(programs());
  assert.deepEqual([on.state, on.tailnet.suffix, on.tailnet.devices.length], ['on', 'made-up.ts.net', 4]);
  fs.writeFileSync(file, 'nonsense');
  assert.equal((await readTailscale(programs())).state, 'failed');
  delete process.env.FAKE_TAILSCALE_STATUS;
  assert.deepEqual((await readTailscale(programs())).state, 'off');
  assert.deepEqual((await readTailscale(() => ({ tailscale: [] }))).state, 'missing');
});

test('Flecha’s own: signs in on a page, then the network opens by address and by name, and no name leaves', options, async (t) => {
  const web = await site();
  const h = host();
  t.after(() => (web.close(), h.stop()));
  await h.apply(OWN);
  await until(() => h.status?.tailscale?.state !== undefined && h.status.tailscale.state !== 'starting');
  if (/proxy set/.test(h.status.tailscale.message ?? '')) return t.skip('this Mac has a proxy set');
  assert.equal(h.status.tailscale.state, 'signin');
  await assert.rejects(h.page(`http://100.64.0.2:${web.port}/`), 'not before it is signed in');
  assert.equal(await h.connection.tailscale.signIn(), 'https://login.example/a/made-up');
  fs.writeFileSync(path.join(h.state, 'signed-in'), '');
  await until(() => h.status.tailscale.state === 'on');
  for (const name of ['100.64.0.2', 'nas', 'nas.made-up.ts.net', '10.20.0.7']) assert.equal(await h.page(`http://${name}:${web.port}/`), 'the nas', name);
  // A device that isn't there: tailscaled would have asked this computer's DNS.
  await assert.rejects(h.page(`http://gone.made-up.ts.net:${web.port}/`));
  // Not the network's: normal windows go direct, so nothing else has any business here.
  await assert.rejects(h.page(`http://127.0.0.1:${web.port}/`));
  await assert.rejects(h.page('http://example.com/'));
  const asked = fs.readFileSync(path.join(h.state, 'asked'), 'utf8').trim().split('\n').map((line) => line.split(':')[0]);
  assert.deepEqual(asked, ['100.64.0.2', '100.64.0.2', '100.64.0.2', '10.20.0.7']);
  // Nobody else on this computer can read its keys.
  assert.equal(fs.statSync(h.state).mode & 0o777, 0o700);
});

test('Flecha’s own stops when nothing uses it, comes back signed in, and goes with the native host', options, async (t) => {
  const h = host();
  t.after(() => h.stop());
  fs.mkdirSync(h.state, { recursive: true });
  fs.writeFileSync(path.join(h.state, 'tailscaled.state'), 'key');
  await h.apply(REST);
  await wait(200);
  assert.equal(fs.existsSync(path.join(h.state, 'pid')), false, 'not started before it is needed');
  await h.apply(OWN);
  await until(() => h.status?.tailscale?.state === 'on' || h.status?.tailscale?.state === 'failed');
  if (h.status.tailscale.state === 'failed') return t.skip(h.status.tailscale.message);
  assert.ok(h.running());
  assert.ok(fs.existsSync(path.join(h.state, 'shielded')), 'signed in by an older Flecha: closed to the network before it is said to be on');
  await h.apply(REST);
  await until(() => !h.running());
  await h.apply(OWN);
  await until(() => h.running());
  await h.apply(undefined);
  await until(() => !h.running());
  await h.apply(OWN);
  await until(() => h.running());
  await h.stop();
  await until(() => !h.running());
});

test('Flecha’s own can’t be closed to the network’s other devices: it doesn’t run', options, async (t) => {
  const h = host();
  process.env.FAKE_TAILSCALE_NO_SET = '1';
  t.after(() => (h.stop(), void delete process.env.FAKE_TAILSCALE_NO_SET));
  fs.mkdirSync(h.state, { recursive: true });
  fs.writeFileSync(path.join(h.state, 'tailscaled.state'), 'key');
  await h.apply(OWN);
  await until(() => h.status?.tailscale?.state === 'failed');
  if (/proxy set/.test(h.status.tailscale.message)) return t.skip('this Mac has a proxy set');
  assert.match(h.status.tailscale.message, /closed to the network/);
  await until(() => !h.running());
});

test('Flecha’s own is no longer needed while it starts: it doesn’t run on by itself', options, async (t) => {
  const h = host();
  t.after(() => h.stop());
  for (const [then, ms] of [[undefined, 0], [undefined, 5], [REST, 0], [REST, 30]] as Array<[Plan | undefined, number]>) {
    await h.apply(OWN);
    await wait(ms);
    await h.apply(then);
    // Time for it to start all the same; and one that was let go of never ends.
    await wait(1000);
    await until(() => !h.running());
  }
});

test('Flecha’s own is killed: said, started again, and signing out leaves nothing', options, async (t) => {
  const h = host();
  t.after(() => h.stop());
  fs.mkdirSync(h.state, { recursive: true });
  fs.writeFileSync(path.join(h.state, 'tailscaled.state'), 'key');
  await h.apply(OWN);
  await until(() => h.status?.tailscale?.state === 'on' || h.status?.tailscale?.state === 'failed');
  if (h.status.tailscale.state === 'failed') return t.skip(h.status.tailscale.message);
  process.kill(Number(fs.readFileSync(path.join(h.state, 'pid'), 'utf8')), 'SIGKILL');
  await until(() => h.status.tailscale.state === 'failed');
  await until(() => h.status.tailscale.state === 'on');
  await h.apply(REST);
  await h.connection.tailscale.signOut();
  assert.equal(fs.existsSync(h.state), false);
});

test('the computer’s, through the relay: opens what it leads to and what was added, says whether macOS has a proxy, and tries where it couldn’t be asked', options, async (t) => {
  const file = path.join(dir, 'through.json');
  fs.writeFileSync(file, statusJson({ Peer: { 'nodekey:01': { DNSName: 'nas.made-up.localhost.', TailscaleIPs: ['100.64.0.2'], Online: true } } }));
  process.env.FAKE_TAILSCALE_STATUS = file;
  const web = await site();
  const h = host();
  t.after(() => (web.close(), h.stop(), void delete process.env.FAKE_TAILSCALE_STATUS));
  const plan: Plan = { way: 'mac', addresses: ['127.0.0.1'], wanted: true, relay: true };
  await h.apply(plan);
  await until(() => h.status?.tailscale?.state === 'on' && h.status.relay);
  if (process.platform === 'darwin') await until(() => typeof h.status.macProxy === 'boolean');
  assert.equal(await h.page(`http://nas.made-up.localhost:${web.port}/`), 'the nas');
  assert.equal(await h.page(`http://127.0.0.1:${web.port}/`), 'the nas');
  await assert.rejects(h.page('http://example.com/'), 'normal windows go direct: nothing else has any business here');
  // No allowed tab is open: there is no relay to get in by.
  await h.apply({ ...plan, wanted: false, relay: false });
  await until(() => !h.status.relay);
  fs.writeFileSync(file, 'nonsense');
  await h.apply(plan);
  await until(() => h.status?.tailscale?.state === 'failed' && h.status.relay);
  assert.equal(await h.page(`http://127.0.0.1:${web.port}/`), 'the nas');
});

test('without its program: said, and nothing opens', options, async (t) => {
  const h = host({ findTailscale: programs(false) });
  t.after(() => h.stop());
  await h.apply(OWN);
  await until(() => /missing|failed/.test(h.status?.tailscale?.state));
  await assert.rejects(h.page('http://100.64.0.2/'));
});

test('beside a proxy: the network never goes to it, a private window gets none of it, and Tor neither', options, async (t) => {
  const file = path.join(dir, 'beside.json');
  // An address of this computer stands for a device's.
  fs.writeFileSync(file, statusJson({ Peer: { 'nodekey:01': { DNSName: 'nas.made-up.ts.net.', TailscaleIPs: ['100.64.0.2'], PrimaryRoutes: ['127.0.0.0/8'], Online: true } } }));
  process.env.FAKE_TAILSCALE_STATUS = file;
  const web = await site();
  const reached: string[] = [];
  const proxy = http.createServer().on('connect', (req, socket) => (reached.push(req.url!), socket.end('HTTP/1.1 502 No\r\n\r\n')));
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const h = host();
  t.after(() => (web.close(), proxy.close(), h.stop(), void delete process.env.FAKE_TAILSCALE_STATUS));
  const settings = { normal: 'p', proxies: [{ id: 'p', name: 'P', kind: 'http', host: '127.0.0.1', port: (proxy.address() as net.AddressInfo).port }] };
  await h.apply({ way: 'mac', addresses: ['localhost', '127.0.0.1'], wanted: true, relay: true }, settings);
  await until(() => h.status?.tailscale?.state === 'on');
  assert.equal(await h.page(`http://127.0.0.1:${web.port}/`), 'the nas', 'added by hand: straight there');
  await assert.rejects(h.page('http://example.com/'));
  assert.deepEqual(reached, ['example.com:80']);
  // Tailscale is turned off: its names go nowhere, not to the proxy either.
  await h.apply({ way: 'mac', addresses: [], wanted: false, relay: false }, settings);
  await assert.rejects(h.page('http://unknown.made-up.ts.net.invalid/'));
  await h.connection.openWindow({ route: 'normal' });
  const before = reached.length;
  for (const session of [...(h.connection as any).relay.sessions.values()].filter(({ name }: any) => name !== 'normal')) {
    await assert.rejects(h.page('http://nas.made-up.ts.net/', session.password));
    await assert.rejects(h.page('http://100.64.0.2/', session.password));
  }
  assert.equal(reached.length, before);
});
