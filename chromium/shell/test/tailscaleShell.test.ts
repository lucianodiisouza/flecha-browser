/** Tailscale in some Spaces and tabs only, against a stand-in Chromium: who gets in, and what happens when something is missing. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { parseStatus, type TailscaleStatus } from '../../shared/tailnet.ts';
import { EXTENSION, ruledOut, standIn, type Asked, type StandIn } from './fixtures/standInChrome.ts';
import { statusJson } from './fixtures/tailnet.ts';

const { outputFiles } = await build({ stdin: { contents: "export * from './connection'; export * from './tailscale'; export { call, callAs } from './hub';", resolveDir: fileURLToPath(new URL('..', import.meta.url)) }, bundle: true, platform: 'browser', format: 'iife', globalName: 'shell', write: false, logLevel: 'silent' });
const patient = (timer: typeof setTimeout | typeof setInterval) => (work: () => void, ms = 0) => timer(work, ms | 0).unref();
const load = ({ chrome, fetch, navigator }: StandIn['globals']) => new Function('chrome', 'fetch', 'navigator', 'setTimeout', 'setInterval', `${outputFiles[0].text}; return shell;`)(chrome, fetch, navigator, patient(setTimeout), patient(setInterval));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => unknown, ms = 5000) {
  for (const deadline = Date.now() + ms; !what(); await wait(10)) if (Date.now() > deadline) throw new Error(`never: ${what}`);
}
async function done<T>(work: Promise<T>): Promise<T> {
  const beat = setInterval(() => {}, 50);
  return work.finally(() => clearInterval(beat));
}

const ON: TailscaleStatus = parseStatus(statusJson());
const NAS = 'http://nas/';
const FULL = 'http://nas.made-up.ts.net/photos';
const CLEAR = 'https://clear.example/';
const heldAt = (url: string) => `${EXTENSION}held.html#${encodeURIComponent(url)}`;

interface Setup {
  tailscale?: object;
  connection?: object;
  /** What this computer's Tailscale answers; an error when it can't be asked. */
  answer?: TailscaleStatus | Error;
  before?(c: StandIn): void;
  incognito?: boolean;
  session?: Record<string, any>;
  local?: Record<string, any>;
}
/** A Flecha with two Spaces, Home (tabs 1 and 2) and Work (tab 3), and a favorite that both show (tab 4). */
async function start({ tailscale = { on: true, way: 'mac', spaces: { work: { on: true, addresses: [] } } }, connection, answer = ON, before, incognito, session, local }: Setup = {}) {
  const chromium = standIn({ incognito, session, local: { tailscale, connection, ...local } });
  chromium.tabs.push(...[1, 2, 3, 4].map((id) => ({ id, url: CLEAR })));
  before?.(chromium);
  const shell = load(chromium.globals);
  await shell.begun;
  const say = { answer };
  const tabs = [{ id: 'a', chromeId: 1, spaceId: 'home' }, { id: 'b', chromeId: 2, spaceId: 'home' }, { id: 'c', chromeId: 3, spaceId: 'work' }, { id: 'd', chromeId: 4 }] as Array<{ id: string; chromeId: number; spaceId?: string }>;
  const spaces = [{ id: 'home', name: 'Home' }, { id: 'work', name: 'Work' }];
  const flashed: string[] = [];
  const opened: string[] = [];
  const registered = shell.registerConnection({ broadcastState() {}, here: () => ({ windowId: 1, chromeId: 1 }), openSettings() {}, open() {}, closeTabs: async () => {}, preferences: () => ({}) });
  if (!incognito) {
    shell.registerTailscale({ tabs: () => tabs, spaces: () => spaces, open: (url: string) => opened.push(url), broadcastState() {}, flash: (_: number, message: string) => flashed.push(message) });
    registered.attach({
      send: (plan: any) => chromium.sent.push(plan),
      running: () => true,
      call: async (method: string, ...params: any[]) => {
        chromium.called.push([method, ...params]);
        if (method === 'signInTailscale') return 'https://login.example/a/1';
        if (method !== 'readTailscale') return {};
        if (say.answer instanceof Error) throw say.answer;
        return say.answer;
      },
    });
  }
  const refused = (url: string, tabId: number, more: Partial<Asked> = {}) => ruledOut(chromium.rules, { url, tabId, ...more });
  const explain = (url: string, tabId: number) => done(shell.callAs({ tabId }, () => shell.call('connection:explain', url)) as Promise<any>);
  return { chromium, shell, tabs, spaces, say, refused, explain, flashed, opened, host: (status: object) => shell.hostEvents.status(status) };
}

test('off: no rule, no listener, nothing asked', async () => {
  const { chromium, shell, refused } = await start({ tailscale: {} });
  await wait(50);
  for (const url of [NAS, FULL, 'http://100.64.0.2/']) assert.equal(refused(url, 1), false, url);
  assert.deepEqual([chromium.fire('request.onErrorOccurred', {}).length, chromium.called.length, shell.tailscaleView('work', 3), shell.tailscaleIn({ spaceId: 'work' })], [0, 0, undefined, undefined]);
  assert.equal(chromium.settings.prediction, undefined);
});

test('a Space that may: its tabs get in; the other Space, shared favorites, unknown tabs and requests of no tab don’t', async () => {
  const { chromium, refused, shell } = await start();
  await until(() => !refused(FULL, 3));
  for (const url of [NAS, FULL, 'http://100.64.0.2:8080/', 'http://[fd7a:115c:a1e0::2]/', 'http://10.20.0.1/', 'https://photos.someone-else.ts.net/']) {
    assert.deepEqual([1, 2, 3, 4, 77, -1].map((tab) => refused(url, tab)), [true, true, false, true, true, true], url);
  }
  // In a page of another site as well: an image, a WebSocket, a call a script makes.
  assert.equal(refused('http://nas/photo.jpg', 1, { type: 'image', initiator: CLEAR }), true);
  assert.equal(refused('ws://nas/live', 1, { type: 'websocket', initiator: CLEAR }), true);
  assert.equal(refused('ws://nas/live', 3, { type: 'websocket', initiator: CLEAR }), false);
  for (const url of [CLEAR, 'http://localhost:3000/', 'http://192.168.1.1/', 'https://blog.other.ts.net/']) assert.equal(refused(url, 1), false, url);
  // Connecting ahead asks no rule, and would look the network's names up.
  await until(() => chromium.settings.prediction === false);
  assert.equal(chromium.proxy(), 'SYSTEM', 'this computer’s own way there');
  assert.deepEqual(shell.tailscaleView('work', 3).devices.map(({ name, url }: any) => `${name} ${url}`), ['desk http://desk/', 'nas http://nas/', 'router http://router/', 'photos http://photos.someone-else.ts.net/']);
  assert.deepEqual(shell.tailscaleView('home', 1).devices, []);
});

test('Flecha starts: closed before Tailscale, or even its own tabs, are known', async () => {
  const chromium = standIn({ local: { tailscale: { on: true, way: 'mac', spaces: { work: { on: true, addresses: ['nas.local'] } } } } });
  const shell = load(chromium.globals);
  await shell.begun;
  for (const url of ['http://100.64.0.2/', 'http://nas.any.ts.net/', NAS, 'http://nas.local/']) assert.equal(ruledOut(chromium.rules, { url, tabId: 3 }), true, url);
  assert.equal(ruledOut(chromium.rules, { url: CLEAR, tabId: 3 }), false);
});

test('Chromium stops the background and starts it again: what was allowed goes on, and nothing else opens meanwhile', async () => {
  const { chromium, refused } = await start();
  await until(() => !refused(FULL, 3));
  await load(chromium.globals).begun;
  assert.deepEqual([1, 3, 4, -1].map((tab) => refused(FULL, tab)), [true, false, true, true]);
});

test('on a Mac, what is kept only goes by the relay: closed to everyone, other extensions too, while no allowed tab is open, and at the next start', async () => {
  const spaces = { work: { on: true, addresses: ['cam.local'] } };
  const { chromium, shell, refused, host, tabs } = await start({ tailscale: { on: true, way: 'mac', spaces } });
  const status = (more: object = {}) => ({ relay: { port: 5555, password: 'p' }, tor: { state: 'off', progress: 0 }, problems: {}, tailscale: ON, macProxy: false, ...more });
  await until(() => !refused(NAS, 3));
  assert.equal(chromium.proxy(), 'SYSTEM', 'until it is known that macOS has no proxy');
  host({ ...status(), relay: undefined });
  await until(() => refused(NAS, 3) && chromium.way(NAS) === 'HOLD');
  assert.equal(chromium.sent.at(-1).tailscale.relay, true);
  host(status());
  await until(() => !refused(NAS, 3));
  assert.deepEqual([NAS, FULL, 'http://100.64.0.2/', 'http://cam.local/', CLEAR, 'http://printer/'].map((url) => chromium.way(url)), ['RELAY', 'RELAY', 'RELAY', 'RELAY', 'DIRECT', 'DIRECT']);
  assert.equal(refused('http://cam.local/', 3), false);
  assert.equal(chromium.local.tailnet.proxied, false);
  const [work] = tabs.splice(2, 1);
  shell.countTabs();
  await until(() => chromium.way(NAS) === 'HOLD' && chromium.way('http://cam.local/') === 'HOLD');
  assert.equal(chromium.way(CLEAR), 'DIRECT');
  tabs.push(work);
  shell.countTabs();
  await until(() => !refused(NAS, 3) && chromium.way(NAS) === 'RELAY');
  // A VPN app turns on macOS's proxy: Chromium keeps to it again, and only the rules hold.
  host(status({ macProxy: true }));
  await until(() => chromium.proxy() === 'SYSTEM' && !refused(NAS, 3));
  assert.deepEqual([refused(NAS, 1), chromium.sent.at(-1).tailscale.relay], [true, false]);
});

test('beside Tailscale, onion names go nowhere either way: by its script, and by a setting of their own once it is off', async () => {
  const onion = 'http://made-up.onion/';
  const { chromium, shell, refused, host, tabs } = await start();
  const status = (more: object = {}) => ({ relay: { port: 5555, password: 'p' }, tor: { state: 'off', progress: 0 }, problems: {}, tailscale: ON, macProxy: false, ...more });
  host(status());
  await until(() => chromium.proxy() === 'SCRIPT' && !refused(NAS, 3));
  assert.deepEqual([onion, NAS, CLEAR].map((url) => chromium.way(url)), ['NOWHERE', 'RELAY', 'DIRECT']);
  // No allowed tab is open: its network is shut, and theirs still is.
  const [work] = tabs.splice(2, 1);
  shell.countTabs();
  await until(() => chromium.way(NAS) === 'HOLD');
  assert.equal(chromium.way(onion), 'NOWHERE');
  tabs.push(work);
  await done(shell.call('tailscale:set', { on: false }));
  await until(() => chromium.proxy() === 'ONION NOWHERE');
  await done(shell.call('tailscale:set', { on: true }));
  // The native host looks again, now that Tailscale asks too.
  host(status());
  await until(() => chromium.proxy() === 'SCRIPT');
  // macOS's own proxy is kept to, whatever else is on.
  host(status({ macProxy: true }));
  await until(() => chromium.proxy() === 'SYSTEM');
});

test('Tailscale can’t be asked: whatever may be its network stays shut elsewhere, and opens where it was allowed', async () => {
  const { refused, explain, shell } = await start({ answer: new Error('No method readTailscale') });
  await until(() => !refused(NAS, 3));
  for (const url of [NAS, 'http://printer/', 'https://nas.any.ts.net/', 'http://100.64.0.2/']) assert.deepEqual([refused(url, 1), refused(url, 3)], [true, false], url);
  const said = await explain('http://printer/', 1);
  assert.deepEqual([said.state, said.tailscale.why, said.tailscale.guess, said.tailscale.space], ['down', 'elsewhere', true, 'Home']);
  assert.match((await done(shell.call('tailscale:get'))).state.message, /older/);
});

test('a name without a dot is refused until Tailscale says it isn’t a device’s, and again once it is', async () => {
  const { refused, explain, say } = await start();
  await until(() => !refused(NAS, 3));
  assert.equal(refused('http://printer/', 1), true);
  const said = await explain('http://printer/', 1);
  assert.deepEqual([said.state, said.tailscale], ['ready', undefined]);
  assert.equal(refused('http://printer/', 1), false);
  assert.equal((await explain(NAS, 1)).tailscale.why, 'elsewhere');
  // A device of that name joins.
  const network = JSON.parse(statusJson());
  network.Peer['nodekey:09'] = { DNSName: 'printer.made-up.ts.net.', TailscaleIPs: ['100.64.0.30'], Online: true };
  say.answer = parseStatus(JSON.stringify(network));
  await explain('http://scanner/', 1);
  await until(() => refused('http://printer/', 1));
});

test('one tab alone: allowed from the page shown instead, until it closes', async () => {
  const { chromium, shell, refused, explain, tabs } = await start({ tailscale: { on: true, way: 'mac', spaces: {} }, before: (c) => (c.tabs[0].url = heldAt(FULL)) });
  const before = await explain(FULL, 1);
  assert.deepEqual([before.tailscale.why, before.tailscale.space], ['elsewhere', 'Home']);
  await done(shell.callAs({ tabId: 1 }, () => shell.call('tailscale:allow', 'tab', FULL)));
  await until(() => !refused(FULL, 1));
  assert.deepEqual([refused(FULL, 2), refused(FULL, -1)], [true, true]);
  assert.equal((await explain(FULL, 1)).state, 'ready');
  assert.deepEqual(shell.tailscaleView('home', 1).tabs, ['a']);
  assert.deepEqual(chromium.local.tailscale.spaces, {}, 'nothing of it is kept');
  tabs.shift();
  chromium.fire('tabs.onRemoved', 1);
  await until(() => refused(FULL, 1));
  assert.equal(shell.tailscaleIn({ chromeId: 1 }).tab, false);
});

test('one Space: allowed from the page shown instead', async () => {
  const { shell, refused, chromium } = await start({ tailscale: { on: true, way: 'mac', spaces: {} } });
  await done(shell.callAs({ tabId: 1 }, () => shell.call('tailscale:allow', 'space', FULL)));
  await until(() => !refused(FULL, 1));
  assert.deepEqual([refused(FULL, 2), refused(FULL, 3)], [false, true]);
  assert.deepEqual(chromium.local.tailscale.spaces, { home: { on: true, addresses: [] } });
});

test('a tab moved to a Space that may not loses its page, and one that had something open there loads again', async () => {
  const session: Record<string, any> = {};
  const { chromium, shell, refused, tabs } = await start({ session, before: (c) => c.tabs.push({ id: 5, url: CLEAR }, { id: 6, url: CLEAR }, { id: 7, url: CLEAR }) });
  tabs.push({ id: 'e', chromeId: 5, spaceId: 'work' }, { id: 'f', chromeId: 6, spaceId: 'work' }, { id: 'g', chromeId: 7, spaceId: 'work' });
  shell.countTabs();
  await until(() => !refused(FULL, 5));
  chromium.tabs.find(({ id }) => id === 3)!.url = FULL;
  chromium.fire('onBeforeRequest', { url: 'ws://nas/live', tabId: 5, type: 'websocket' });
  chromium.fire('onResponseStarted', { url: 'http://nas/stream', ip: '100.64.0.2', tabId: 6, type: 'xmlhttprequest', fromCache: false });
  // It has gone on to another page since.
  chromium.fire('onResponseStarted', { url: 'http://nas/stream', ip: '100.64.0.2', tabId: 7, type: 'xmlhttprequest', fromCache: false });
  chromium.fire('onCommitted', { tabId: 7, frameId: 0, url: CLEAR });
  await until(() => session.tailscaleSession?.spoke.join() === '5,6');
  for (const tab of tabs) tab.spaceId = 'home';
  shell.countTabs();
  await until(() => chromium.moved.length);
  await until(() => chromium.reloaded.length === 2);
  assert.deepEqual([chromium.moved, chromium.reloaded], [[{ tab: 3, url: heldAt(FULL) }], [5, 6]]);
  assert.equal(refused(FULL, 3), true);
});

test('added by hand: kept to the Space that names it, whatever Tailscale does', async () => {
  const spaces = { home: { on: true, addresses: ['192.168.1.0/24', 'cam.local'] }, work: { on: true, addresses: [] } };
  const { shell, refused, explain, chromium } = await start({ tailscale: { on: true, way: 'mac', spaces }, answer: { state: 'off', message: 'Tailscale is turned off' } });
  await until(() => !refused('http://cam.local/', 1));
  for (const url of ['http://192.168.1.7/', 'http://cam.local:81/']) assert.deepEqual([1, 3, 4, -1].map((tab) => refused(url, tab)), [false, true, true, true], url);
  assert.equal((await explain('http://cam.local/', 3)).tailscale.added, true);
  // Tailscale itself is off: held where it is allowed, and nobody's DNS is asked.
  await until(() => refused(FULL, 3));
  assert.deepEqual([(await explain(FULL, 3)).state, (await explain(FULL, 3)).tailscale.why], ['down', 'down']);
  // Allowed in Work too, by what covers it.
  await done(shell.callAs({ tabId: 3 }, () => shell.call('tailscale:allow', 'space', 'http://192.168.1.7/')));
  assert.deepEqual(chromium.local.tailscale.spaces.work, { on: true, addresses: ['192.168.1.0/24'] });
  assert.deepEqual(await done(shell.call('tailscale:addresses', 'work', 'nas.local, 300.1.1.1')), ['300.1.1.1']);
  // The Space goes, and with it what was kept to it alone.
  assert.equal(refused('http://cam.local/', 3), true);
});

test('Tor: not even where it is allowed, and it says so', async () => {
  const { refused, explain, host } = await start({ connection: { normal: 'tor', proxies: [] } });
  host({ relay: { port: 5555, password: 'p' }, tor: { state: 'on', progress: 100 }, problems: {}, tailscale: ON });
  await wait(300);
  for (const url of [FULL, NAS, 'http://100.64.0.2/']) assert.deepEqual([refused(url, 1), refused(url, 3)], [true, true], url);
  assert.equal((await explain(FULL, 3)).tailscale.why, 'tor');
});

test('through a proxy: allowed once the relay, which knows the way there, has them', async () => {
  const proxies = [{ id: 'vpn', name: 'VPN', kind: 'socks5', host: 'vpn.example', port: 1080 }];
  const { chromium, refused, host } = await start({ connection: { normal: 'vpn', proxies } });
  await wait(50);
  assert.equal(refused(FULL, 3), true);
  assert.deepEqual(chromium.sent.at(-1).tailscale, { way: 'mac', addresses: [], wanted: true, relay: false });
  host({ relay: { port: 5555, password: 'p' }, tor: { state: 'off', progress: 0 }, problems: {}, tailscale: ON });
  await until(() => !refused(FULL, 3));
  assert.deepEqual([refused(FULL, 1), chromium.proxy()], [true, 'RELAY']);
});

test('Flecha’s own: only the network goes to it, only while an allowed tab is open, and not before it is there', async () => {
  const own = { on: true, way: 'own', spaces: { work: { on: true, addresses: ['cam.local'] } } };
  const { chromium, shell, refused, explain, host, tabs, opened } = await start({ tailscale: own });
  const status = (tailscale: object) => ({ relay: { port: 5555, password: 'p' }, tor: { state: 'off', progress: 0 }, problems: {}, tailscale, macProxy: false });
  await until(() => chromium.sent.length);
  // Not before it is known that this takes no other proxy's place.
  assert.equal(chromium.proxy(), 'SYSTEM');
  assert.equal((await explain('http://100.64.0.2/', 3)).tailscale.why, 'starting');
  host({ ...status({ state: 'starting' }), relay: undefined });
  await until(() => chromium.sent.at(-1).tailscale.relay);
  assert.deepEqual(chromium.sent.at(-1).tailscale, { way: 'own', addresses: ['cam.local'], wanted: true, relay: true });
  await until(() => chromium.proxy() === 'SCRIPT');
  assert.deepEqual([chromium.way('http://100.64.0.2/'), chromium.way(CLEAR), chromium.way('http://cam.local/')], ['HOLD', 'DIRECT', 'HOLD']);
  assert.equal(refused('http://100.64.0.2/', 3), true);
  host(status({ state: 'signin', message: 'Tailscale is signed out' }));
  await until(() => chromium.way('http://100.64.0.2/') === 'RELAY');
  assert.equal(refused('http://100.64.0.2/', 3), true);
  assert.equal((await explain('http://100.64.0.2/', 3)).tailscale.why, 'signin');
  await done(shell.call('tailscale:signIn'));
  assert.deepEqual(opened, ['https://login.example/a/1']);
  host(status(ON));
  await until(() => !refused(NAS, 3));
  assert.deepEqual([NAS, FULL, 'http://10.20.0.1/', CLEAR, 'http://192.168.1.1/'].map((url) => chromium.way(url)), ['RELAY', 'RELAY', 'RELAY', 'DIRECT', 'DIRECT']);
  assert.deepEqual([refused(FULL, 1), refused(FULL, -1)], [true, true]);
  // Never asked of this computer's Tailscale.
  assert.equal(chromium.called.some(([method]) => method === 'readTailscale'), false);
  tabs.splice(2, 1);
  shell.countTabs();
  await until(() => chromium.way('http://100.64.0.2/') === 'HOLD');
  assert.equal(chromium.sent.at(-1).tailscale.wanted, false);
  assert.equal(refused(NAS, 3), true);
});

test('Flecha’s own, and the native host stops, or another extension takes the proxy: the network is shut, the rest goes on', async () => {
  const { chromium, shell, refused, explain, host } = await start({ tailscale: { on: true, way: 'own', spaces: { work: { on: true, addresses: [] } } } });
  const there = () => host({ relay: { port: 5555, password: 'p' }, tor: { state: 'off', progress: 0 }, problems: {}, tailscale: ON, macProxy: false });
  there();
  await until(() => !refused(NAS, 3));
  shell.hostEvents.gone('Flecha’s helper stopped');
  await until(() => refused(NAS, 3));
  assert.deepEqual([chromium.way(NAS), chromium.way(CLEAR), refused(CLEAR, 3)], ['HOLD', 'DIRECT', false]);
  assert.match((await explain(NAS, 3)).tailscale.message, /helper stopped/);
  there();
  await until(() => !refused(NAS, 3));
  chromium.other.add('proxy');
  chromium.fire('proxy.onChange', { levelOfControl: 'controlled_by_other_extensions' });
  await until(() => refused(NAS, 3));
  assert.equal(refused(CLEAR, 3), false);
  assert.deepEqual(chromium.moved, [], 'other pages stay');
});

test('Flecha’s own beside a proxy of this computer’s, or where that can’t be known: no script takes its place, and it says so', async () => {
  const own = { on: true, way: 'own', spaces: { work: { on: true, addresses: [] } } };
  const up = { relay: { port: 5555, password: 'p' }, tor: { state: 'off', progress: 0 }, problems: {}, tailscale: ON };
  const mac = await start({ tailscale: own });
  mac.host({ ...up, macProxy: false });
  await until(() => !mac.refused(NAS, 3));
  mac.host({ ...up, macProxy: true });
  await until(() => mac.refused(NAS, 3) && mac.chromium.proxy() === 'SYSTEM');
  assert.match((await mac.explain(NAS, 3)).tailscale.message, /macOS has a proxy set/);
  const elsewhere = await start({ tailscale: own, before: (c) => ((c.globals.navigator as { userAgent: string }).userAgent = 'Mozilla/5.0 (X11; Linux x86_64)') });
  elsewhere.host(up);
  await wait(50);
  assert.deepEqual([elsewhere.chromium.proxy(), elsewhere.refused(NAS, 3), elsewhere.refused(CLEAR, 3)], ['SYSTEM', true, false]);
  const { why, message } = (await elsewhere.explain(NAS, 3)).tailscale;
  assert.equal(why, 'down');
  assert.match(message, /can’t tell/);
  // Through a proxy of Flecha's, everything goes to the relay as it is: nothing is taken from anyone.
  const proxies = [{ id: 'vpn', name: 'VPN', kind: 'socks5', host: 'vpn.example', port: 1080 }];
  const through = await start({ tailscale: own, connection: { normal: 'vpn', proxies } });
  through.host(up);
  await until(() => !through.refused(NAS, 3));
  assert.equal(through.chromium.proxy(), 'RELAY');
});

test('a public name that leads into the network is the network’s from then on, unless a proxy answers for everyone', async () => {
  const { chromium, refused, host } = await start({ before: (c) => (c.tabs[0].url = 'https://files.example/') });
  const beside = (macProxy: boolean) => host({ relay: { port: 5555, password: 'p' }, tor: { state: 'off', progress: 0 }, problems: {}, tailscale: ON, macProxy });
  beside(false);
  await until(() => !refused(NAS, 3) && chromium.proxy() === 'SCRIPT');
  const answer = (url: string, ip: string, more = {}) => chromium.fire('onResponseStarted', { url, ip, tabId: 1, fromCache: false, ...more });
  answer(CLEAR, '203.0.113.5');
  answer('https://files.example/', '100.64.0.2', { fromCache: true });
  await wait(30);
  assert.equal(refused('https://files.example/', 1), false);
  answer('https://files.example/', '100.64.0.2');
  await until(() => chromium.moved.length);
  assert.deepEqual(chromium.moved, [{ tab: 1, url: heldAt('https://files.example/') }]);
  assert.deepEqual([refused('https://files.example/', 1), refused('https://files.example/', 3)], [true, false]);
  // It leads elsewhere now.
  answer('https://files.example/', '203.0.113.6', { tabId: 3 });
  await until(() => !refused('https://files.example/', 1));
  beside(true);
  await until(() => chromium.proxy() === 'SYSTEM');
  answer('https://other.example/', '100.64.0.2');
  await wait(50);
  assert.equal(refused('https://other.example/', 1), false);
});

test('rules that Chromium doesn’t take: nobody gets in', async () => {
  const { chromium, shell, refused, explain } = await start({ tailscale: { on: true, way: 'mac', spaces: {} } });
  await until(() => refused(NAS, 1));
  chromium.noRules = true;
  await done(shell.call('setTailscaleInSpace', 'work', true));
  await done(shell.call('tailscale:addresses', 'work', 'cam.local'));
  await wait(50);
  assert.equal(refused(NAS, 3), true);
  assert.equal((await explain(NAS, 3)).tailscale.why, 'down');
});

test('something in a page is refused: said once, without a button for the page to have pressed', async () => {
  const { chromium, refused, flashed } = await start();
  await until(() => !refused(NAS, 3));
  const blocked = (url: string, tabId: number) => chromium.fire('request.onErrorOccurred', { url, tabId, type: 'image', error: 'net::ERR_BLOCKED_BY_CLIENT' });
  blocked('https://ads.example/x.gif', 1);
  assert.equal(flashed.length, 0);
  blocked('http://nas/a.jpg', 1);
  blocked('http://nas/b.jpg', 1);
  assert.equal(flashed.length, 1);
});

test('a page that didn’t open is shown Flecha’s own; one that Chromium asks about for want of https opens by another name, or is left to it', async () => {
  const { chromium, refused } = await start();
  await until(() => !refused(NAS, 3));
  const failed = (tabId: number, url: string, error: string) => chromium.fire('onErrorOccurred', { tabId, frameId: 0, url, error });
  failed(1, NAS, 'net::ERR_BLOCKED_BY_CLIENT');
  failed(3, NAS, 'net::ERR_BLOCKED_BY_CLIENT');
  await until(() => chromium.moved.length === 2);
  failed(3, NAS, 'net::ERR_BLOCKED_BY_CLIENT');
  await wait(50);
  assert.deepEqual(chromium.moved.map(({ tab, url }) => [tab, url]), [[1, heldAt(NAS)], [3, heldAt(NAS)]]);
  for (const [address, opens] of [[FULL, 'http://nas/photos'], ['http://photos.someone-else.ts.net:81/a?b', 'http://100.64.0.4:81/a?b']]) {
    chromium.moved.length = 0;
    failed(3, address, 'net::ERR_BLOCKED_BY_CLIENT');
    await until(() => chromium.moved.length === 1);
    failed(3, address, 'net::ERR_BLOCKED_BY_CLIENT');
    await until(() => chromium.moved.length === 2);
    assert.deepEqual(chromium.moved.map(({ url }) => url), [heldAt(address), opens]);
    // https was seen to fail: no doubt the first time already.
    chromium.moved.length = 0;
    chromium.fire('onBeforeNavigate', { tabId: 3, frameId: 0, url: address });
    chromium.fire('request.onErrorOccurred', { tabId: 3, type: 'main_frame', url: address.replace('http:', 'https:'), error: 'net::ERR_TUNNEL_CONNECTION_FAILED' });
    failed(3, address, 'net::ERR_BLOCKED_BY_CLIENT');
    await until(() => chromium.moved.length === 1);
    assert.equal(chromium.moved[0].url, opens);
    // Elsewhere it is refused, again and again.
    chromium.moved.length = 0;
    for (let i = 1; i < 4; i++) {
      failed(1, address, 'net::ERR_BLOCKED_BY_CLIENT');
      await until(() => chromium.moved.length === i);
    }
    assert.deepEqual(chromium.moved.map(({ url }) => url), [heldAt(address), heldAt(address), heldAt(address)]);
  }
});

test('a device without https: Chromium’s own try of it isn’t the last word, and what is refused is held as it was asked for', async () => {
  const { chromium, refused } = await start();
  await until(() => !refused(NAS, 3));
  const secure = FULL.replace('http:', 'https:');
  for (const tabId of [1, 3]) chromium.fire('onBeforeNavigate', { tabId, frameId: 0, url: FULL });
  chromium.fire('onErrorOccurred', { tabId: 3, frameId: 0, url: secure, error: 'net::ERR_TUNNEL_CONNECTION_FAILED' });
  chromium.fire('onErrorOccurred', { tabId: 1, frameId: 0, url: secure, error: 'net::ERR_BLOCKED_BY_CLIENT' });
  await until(() => chromium.moved.length);
  await wait(50);
  assert.deepEqual(chromium.moved, [{ tab: 1, url: heldAt(FULL) }]);
  // http fails too.
  chromium.fire('onErrorOccurred', { tabId: 3, frameId: 0, url: FULL, error: 'net::ERR_EMPTY_RESPONSE' });
  await until(() => chromium.moved.length === 2);
  assert.deepEqual(chromium.moved[1], { tab: 3, url: heldAt(FULL).replace('#', '?failed#') });
});

test('turned on: old service workers of the network’s sites go; turned off: everything opens as before', async () => {
  const { chromium, shell, refused } = await start({ tailscale: {}, before: (c) => (c.visited = [FULL, 'http://100.64.0.2:8080/x', CLEAR, 'http://nas.made-up.ts.net/other']) });
  await done(shell.call('tailscale:set', { on: true }));
  assert.deepEqual(chromium.called.find(([method]) => method === 'forgetWorkers')?.[1], ['http://nas.made-up.ts.net', 'http://100.64.0.2:8080']);
  await until(() => refused(NAS, 1));
  await done(shell.call('tailscale:set', { on: false }));
  await until(() => !refused(NAS, 1));
  await until(() => chromium.settings.prediction === undefined);
  assert.deepEqual([...chromium.rules.keys()].filter((id) => id >= 9200), []);
});

test('incognito windows: never, by the rules and by their own copy of the shell, which says so', async () => {
  const { chromium, explain } = await start({ incognito: true, local: { tailnet: { known: ON.tailnet, learned: [] } } });
  const stopped = (url: string) => chromium.fire('onBeforeRequest', { requestId: '1', method: 'GET', frameId: 0, tabId: 3, type: 'main_frame', url }).some((answer) => answer?.cancel);
  assert.deepEqual([stopped(FULL), stopped('http://100.64.0.2/'), stopped(CLEAR)], [true, true, false]);
  assert.equal((await explain(FULL, 3)).tailscale.why, 'incognito');
});
