/** The shell's half of Settings › Connection, against a stand-in Chromium: what it lets out, and when. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Store } from '../../shared/store.ts';
import { addressVerdict } from '../lib/connectionCheck.ts';
import { EXTENSION, ruledOut, standIn, type Asked, type StandIn } from './fixtures/standInChrome.ts';

const { outputFiles } = await build({ stdin: { contents: "export * from './connection'; export { call, handle, listen } from './hub';", resolveDir: fileURLToPath(new URL('..', import.meta.url)) }, bundle: true, platform: 'browser', format: 'iife', globalName: 'shell', write: false, logLevel: 'silent' });
/** connection.ts with a browser of its own, so that one test's doesn't hear of another's. */
const load = ({ chrome, fetch, navigator }: StandIn['globals']) => new Function('chrome', 'fetch', 'navigator', 'setTimeout', 'setInterval', `${outputFiles[0].text}; return shell;`)(chrome, fetch, navigator, patient(setTimeout), patient(setInterval));
/** A browser's timers, which take a delay as 32 bits whatever it was, and which the end of the tests doesn't wait for: Tor stops two minutes after its last page. */
const patient = (timer: typeof setTimeout | typeof setInterval) => (work: () => void, ms = 0) => timer(work, ms | 0).unref();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => unknown, ms = 5000) {
  for (const deadline = Date.now() + ms; !what(); await wait(10)) if (Date.now() > deadline) throw new Error(`never: ${what}`);
}
/** Waits for the shell, whose own timers nobody waits for. */
async function done<T>(work: Promise<T>): Promise<T> {
  const beat = setInterval(() => {}, 50);
  return work.finally(() => clearInterval(beat));
}
const up = (patch: object = {}) => ({ relay: { port: 5555, password: 'relay-password' }, tor: { state: 'on', progress: 100 }, problems: {}, ...patch });
const ONION = 'http://secret.onion/';
const CLEAR = 'https://clear.example/?visitor=123';

/** connection.ts as a session of Flecha begins it, with the native host's answers up to the test. */
async function start(connection: object, options: Parameters<typeof standIn>[0] & { before?(c: StandIn): void } = {}) {
  const chromium = standIn({ ...options, local: { ...options.local, connection } });
  options.before?.(chromium);
  const shell = load(chromium.globals);
  await shell.begun;
  const closed: number[] = [];
  const context = { broadcastState() {}, here: () => ({ windowId: 1, chromeId: 1 }), openSettings() {}, open() {}, closeTabs: async (ids: number[]) => void (closed.push(...ids), (chromium.tabs = chromium.tabs.filter((t) => !ids.includes(t.id)))), preferences: () => ({}) };
  const registered = shell.registerConnection(context);
  if (!options.incognito) registered.attach({ send: (plan: any) => chromium.sent.push(plan), running: () => true, call: async (method: string, ...params: any[]) => (chromium.called.push([method, ...params]), {}) });
  return { chromium, shell, closed, context, view: (url = 'https://example.com/') => shell.connectionView(url, 1) };
}
/** Whether a request of a page is stopped, by a rule or by a listener that may stop it. */
function stopped(chromium: StandIn, request: Asked & { requestId?: string; method?: string }): boolean {
  return ruledOut(chromium.rules, request) || chromium.fire('onBeforeRequest', { requestId: '1', method: 'GET', frameId: 0, tabId: 1, type: 'main_frame', ...request }).some((answer) => answer?.cancel);
}
const tor = { normal: 'tor', proxies: [] };
const direct = { normal: 'direct', proxies: [] };

test('another extension takes the proxy: nothing goes out, and the sidebar says so', async () => {
  const { chromium, shell, view } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: 'chrome://newtab/' }, { id: 2, url: CLEAR }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  assert.equal(stopped(chromium, { url: CLEAR }), false);
  chromium.other.add('proxy');
  chromium.fire('proxy.onChange', { levelOfControl: 'controlled_by_other_extensions' });
  await until(() => view()?.state === 'down');
  assert.match(view().message, /extension/);
  for (const type of ['main_frame', 'image', 'websocket']) assert.equal(stopped(chromium, { url: CLEAR, type }), true, type);
  // What an open page still reports passes every rule: the page goes, and its reports with it.
  let dropped = 0;
  chromium.onForget = () => dropped++;
  await until(() => dropped);
  assert.deepEqual(chromium.moved, [{ tab: 2, url: `${EXTENSION}held.html#${encodeURIComponent(CLEAR)}` }]);
  // Its own again once the other lets go.
  chromium.other.delete('proxy');
  chromium.fire('proxy.onChange', { levelOfControl: 'controlled_by_this_extension' });
  await until(() => view()?.state === 'ready');
  assert.equal(stopped(chromium, { url: CLEAR }), false);
});

test('another extension has the proxy already as Flecha starts: closed from the first moment', async () => {
  const { chromium } = await start(tor, { before: (c) => c.other.add('proxy') });
  assert.equal(stopped(chromium, { url: CLEAR }), true);
});

test('another extension decides about WebRTC: through a proxy, pages then get none', async () => {
  const proxies = [{ id: 'vpn', name: 'VPN', kind: 'socks5', host: 'vpn.example', port: 1080 }];
  const { chromium, shell, view } = await start({ normal: 'vpn', proxies });
  const none = () => chromium.scripts.get('flecha-no-webrtc').matches.includes('https://*/*');
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  assert.equal(none(), false, 'Chromium’s setting is enough while it is Flecha’s');
  chromium.other.add('webrtc');
  chromium.fire('webrtc.onChange', { levelOfControl: 'controlled_by_other_extensions' });
  await until(none);
});

test('the first page of a new incognito window can’t go out, before its shell runs', async () => {
  const { chromium, shell, view } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: CLEAR }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  // The regular copy never hears of an incognito tab: to it, that's a tab it doesn't know.
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 77, initiator: 'https://example.com' }), true);
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 1 }), false);
  // A normal tab that a page opens is held for as long as it takes to know it, then goes on.
  chromium.tabs.push({ id: 2, url: '' });
  chromium.fire('tabs.onCreated', { id: 2, url: '' });
  chromium.fire('onErrorOccurred', { tabId: 2, frameId: 0, url: CLEAR, error: 'net::ERR_BLOCKED_BY_CLIENT' });
  await until(() => chromium.moved.some((m) => m.tab === 2 && m.url === CLEAR));
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 2 }), false);
  // Direct windows have nothing to lose by it.
  const open = await start(direct);
  assert.equal(stopped(open.chromium, { url: CLEAR, tabId: 77 }), false);
});

test('Tor is chosen: incognito windows are closed from that moment, not once Tor is there', async () => {
  const { chromium, shell } = await start(direct);
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 77 }), false);
  await done(shell.call('connection:set', { normal: 'tor' }));
  assert.equal(chromium.proxy(), 'HOLD');
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 77 }), true);
});

test('incognito tabs are stopped whatever the version of Chromium: from 160 it should send them along, which nobody has seen yet', async () => {
  const { chromium, shell, view } = await start(tor, { version: 160 });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 77 }), true);
});

test('incognito beside direct windows: what was stopped while the shell started is loaded again, once', async () => {
  const chromium = standIn({ incognito: true });
  const shell = load(chromium.globals);
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 5, type: 'script' }), true, 'nobody knows yet which way pages may go');
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 5 }), true);
  await shell.begun;
  assert.deepEqual(chromium.reloaded, [5]);
  assert.equal(stopped(chromium, { url: CLEAR, tabId: 5 }), false);
  // Where they may not open at all, it isn't.
  const shut = standIn({ incognito: true, local: { connection: tor } });
  const other = load(shut.globals);
  assert.equal(stopped(shut, { url: CLEAR, tabId: 5 }), true);
  await other.begun;
  assert.deepEqual(shut.reloaded, []);
});

test('incognito windows open nothing while Tor is chosen, and no onion site ever', async () => {
  const shut = await start(tor, { incognito: true });
  assert.equal(stopped(shut.chromium, { url: CLEAR }), true);
  assert.equal(stopped(shut.chromium, { url: `${EXTENSION}held.html#x` }), false, 'Flecha’s own page says why');
  const open = await start(direct, { incognito: true });
  assert.equal(stopped(open.chromium, { url: CLEAR }), false);
  assert.equal(stopped(open.chromium, { url: ONION }), true);
});

test('onion sites are asked for only once they are known to go to Tor', async () => {
  const { chromium, shell } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: '' }) });
  assert.equal(stopped(chromium, { url: ONION }), true);
  shell.hostEvents.status(up({ tor: { state: 'starting', progress: 50 } }));
  await until(() => chromium.proxy() === 'RELAY');
  await wait(30);
  assert.equal(stopped(chromium, { url: ONION }), true);
  shell.hostEvents.status(up());
  await until(() => !stopped(chromium, { url: ONION }));
  assert.equal(shell.addressFor(ONION), ONION);
  // Another extension takes the proxy: Chromium would ask the DNS, and the relay's password would go to whoever is there.
  const taken = await start(tor, { before: (c) => c.other.add('proxy') });
  taken.shell.hostEvents.status(up());
  await wait(300);
  assert.equal(stopped(taken.chromium, { url: ONION }), true);
  assert.deepEqual(taken.chromium.asked.filter((a) => a.key && a.through !== 'RELAY'), []);
});

test('where the rest doesn’t go through Tor, onion sites don’t open, and a page left of one gets nothing', async () => {
  const proxies = [{ id: 'vpn', name: 'VPN', kind: 'socks5', host: 'vpn.example', port: 1080 }];
  for (const settings of [direct, { normal: 'vpn', proxies }]) {
    const { chromium, shell } = await start(settings);
    // Tor is there, for a private window.
    shell.hostEvents.status(up({ windows: 1 }));
    await wait(50);
    assert.equal(stopped(chromium, { url: ONION }), true);
    assert.match(shell.addressFor(ONION), /held\.html/);
    const { state, off } = await shell.call('connection:explain', ONION);
    assert.deepEqual([state, off], ['down', true]);
    // Behind the Back button, from when normal windows went through Tor.
    for (const type of ['main_frame', 'image', 'xmlhttprequest', 'websocket']) {
      assert.equal(stopped(chromium, { url: CLEAR, type, initiator: 'http://secret.onion', top: ONION }), true, type);
      assert.equal(stopped(chromium, { url: CLEAR, type, initiator: 'null', top: ONION }), true, `${type}, from a sandboxed frame`);
    }
  }
});

test('Tor is left: pages are held, then gone, then what they had to report, and only then is it direct', async () => {
  const { chromium, shell, view, closed } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: ONION, title: 'Secret' }, { id: 2, url: CLEAR }, { id: 3, url: `${EXTENSION}held.html#${encodeURIComponent(CLEAR)}` }, { id: 4, url: 'about:blank' }, { id: 5, url: 'http://localhost:3000/' }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  chromium.stays.add(1);
  const dropped: string[] = [];
  chromium.onForget = () => dropped.push(chromium.proxy());
  let over = false;
  void shell.call('connection:set', { normal: 'direct' }).then(() => (over = true));
  await until(() => chromium.proxy() === 'HOLD');
  // A page that doesn't go: said, and held for as long as it takes.
  await until(() => /Secret/.test(view()?.message ?? ''));
  assert.deepEqual([view().state, chromium.proxy(), dropped.length, over], ['down', 'HOLD', 0, false]);
  // The native host has news meanwhile: that doesn't let anything through.
  shell.hostEvents.status(up({ windows: 1 }));
  await wait(50);
  assert.equal(chromium.proxy(), 'HOLD');
  assert.equal(chromium.local.connection.normal, 'tor', 'should Flecha quit now, it starts closed');
  chromium.tabs = chromium.tabs.filter((t) => t.id !== 1);
  await until(() => over);
  assert.deepEqual(dropped, ['HOLD']);
  assert.deepEqual([chromium.proxy(), view()], ['SYSTEM', undefined]);
  assert.deepEqual(closed.sort(), [2, 3, 4], 'a page that still waited would open directly by itself');
  assert.deepEqual(chromium.tabs.map(({ id }) => id), [5]);
});

test('Tor is left, pages kept: all but onion ones, and those that have one inside', async () => {
  const framed = 'https://framed.example/';
  const { chromium, shell, view, closed } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: ONION }, { id: 2, url: CLEAR }, { id: 3, url: framed, frames: ['https://ads.example/', ONION] }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  assert.deepEqual(await shell.call('connection:exposes', { normal: 'direct' }), { pages: 3, through: 'Tor', shown: 'your address' });
  assert.equal(await shell.call('connection:exposes', { offerOnion: false }), undefined);
  void shell.call('connection:set', { normal: 'direct' }, true);
  await until(() => chromium.proxy() === 'SYSTEM');
  assert.deepEqual(closed.sort(), [1, 3]);
  assert.deepEqual(chromium.moved.map(({ tab }) => tab), [1, 3]);
  assert.deepEqual(chromium.reloaded, []);
});

test('an onion site has no worker that would outlive its page, and report directly once Tor is left', async () => {
  const { chromium } = await start(tor);
  const cancelled = (...names: string[]) => chromium.fire('onBeforeSendHeaders', { url: `${ONION}worker.js`, requestHeaders: names.map((name) => ({ name, value: 'x' })) }).some((answer) => answer?.cancel);
  assert.equal(cancelled('Accept', 'Service-Worker'), true);
  assert.equal(cancelled('Accept'), false);
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../features/noWebrtc.ts', import.meta.url))], bundle: true, format: 'iife', write: false, logLevel: 'silent' });
  const left = (origin: string) => {
    class Navigator {
      get serviceWorker() {
        return {};
      }
    }
    const window: Record<string, unknown> = { origin, Navigator, RTCPeerConnection: 1, SharedWorker: 1 };
    new Function('window', 'Navigator', outputFiles[0].text)(window, Navigator);
    return ['RTCPeerConnection', 'SharedWorker'].filter((name) => name in window).concat('serviceWorker' in Navigator.prototype ? ['serviceWorker'] : []);
  };
  assert.deepEqual(left('https://secret.onion'), []);
  assert.deepEqual(left('https://clear.example'), ['SharedWorker', 'serviceWorker']);
});

test('a page in Peek is no tab, and goes all the same when its way changes', async () => {
  const { chromium, shell, view } = await start(tor);
  chromium.windows.push({ id: 7 }, { id: 8 });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  const closed = () => chromium.called.filter(([method]) => method === 'closePeek').map(([, id, proxy]) => `${id} ${proxy}`);
  await done(shell.call('connection:set', { normal: 'direct' }, true));
  assert.deepEqual([...new Set(closed())], ['7 HOLD', '8 HOLD']);
  chromium.called.length = 0;
  await done(shell.call('connection:set', { normal: 'tor' }));
  assert.deepEqual([...new Set(closed())], ['7 HOLD', '8 HOLD']);
});

test('Tor is left, pages kept: an onion page can’t leave an address of its own to be opened directly', async () => {
  const own = 'https://its-own.example/?visitor=123';
  const heldOwn = `${EXTENSION}held.html#${encodeURIComponent(own)}`;
  const { chromium, shell, view, closed } = await start(tor, { before: (c) => c.tabs.push(...[1, 2, 3].map((id) => ({ id, url: ONION })), { id: 4, url: ONION }, { id: 5, url: CLEAR }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  const go = (id: number, url: string) => {
    chromium.fire('onCommitted', { tabId: id, frameId: 0, url });
    Object.assign(chromium.tabs.find((t) => t.id === id)!, { url, pendingUrl: undefined });
  };
  for (const id of [1, 2, 3, 4]) go(id, ONION);
  // One sent its tab on while Tor didn't answer, so Flecha's page has been waiting in its place.
  go(3, heldOwn);
  // One led to a clear page, which opened through Tor: that is a page like any other.
  go(4, CLEAR);
  // One is on its way as the way is cut, one is there first and fails, and opens another tab.
  chromium.tabs[0].pendingUrl = own;
  void shell.call('connection:set', { normal: 'direct' }, true);
  go(2, heldOwn);
  chromium.tabs.push({ id: 6, url: '', pendingUrl: own, openerTabId: 2 });
  chromium.fire('tabs.onCreated', { id: 6, openerTabId: 2 });
  go(6, heldOwn);
  await until(() => chromium.proxy() === 'SYSTEM');
  assert.deepEqual(closed.sort(), [1, 2, 3, 6]);
  assert.deepEqual(chromium.tabs.map(({ id, url }) => [id, url]), [[4, CLEAR], [5, CLEAR]]);
});

test('Tor is left, and what pages had to report can’t be dropped: said, held, and tried again when asked', async () => {
  const { chromium, shell, view } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: ONION }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  chromium.onForget = () => {
    throw new Error('Browsing history and downloads are not permitted to be removed.');
  };
  await done(shell.call('connection:set', { normal: 'direct' }));
  assert.deepEqual([chromium.proxy(), view().state], ['HOLD', 'down']);
  assert.match(view().message, /report/);
  chromium.onForget = undefined;
  await done(shell.call('retryConnection'));
  await until(() => chromium.proxy() === 'SYSTEM');
});

test('Tor is chosen again while the reports are being dropped: no tab closes for a way that isn’t taken', async () => {
  const { chromium, shell, view, closed } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: CLEAR }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  let drop: (() => void) | undefined;
  chromium.onForget = () => new Promise<void>((resolve) => (drop = resolve));
  void shell.call('connection:set', { normal: 'direct' });
  await until(() => drop);
  await done(shell.call('connection:set', { normal: 'tor' }));
  drop!();
  await wait(100);
  assert.deepEqual(closed, []);
  assert.equal(chromium.local.connection.normal, 'tor');
});

test('tabs that can’t be closed don’t open directly instead', async () => {
  const { chromium, shell, context, view } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: CLEAR }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  context.closeTabs = async () => {
    throw new Error('no');
  };
  await done(shell.call('connection:set', { normal: 'direct' }));
  assert.deepEqual([chromium.proxy(), view().state], ['HOLD', 'down']);
});

test('a setting that can’t be made holds everything, also when nothing can be dropped', async () => {
  const { chromium, shell, view } = await start(tor);
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  chromium.onForget = () => {
    throw new Error('not permitted');
  };
  // The relay is on another port, and the setting still leads to the old one.
  chromium.refuse = true;
  shell.hostEvents.status(up({ relay: { port: 6666, password: 'relay-password' } }));
  await until(() => chromium.proxy() === 'HOLD');
});

test('Tor is chosen, and a page stays: it is named, until it has gone', async () => {
  const { chromium, shell, view } = await start(direct, { before: (c) => c.tabs.push({ id: 1, url: 'https://chat.example/', title: 'Chat' }, { id: 2, url: CLEAR }) });
  chromium.stays.add(1);
  await done(shell.call('connection:set', { normal: 'tor' }));
  chromium.fire('onCommitted', { tabId: 2, frameId: 0, url: chromium.tabs[1].url });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  assert.equal(view().message, undefined, 'it may only be slow');
  await until(() => view().message);
  assert.match(view().message, /“Chat”.*old/);
  chromium.fire('onCommitted', { tabId: 1, frameId: 0, url: 'https://chat.example/' });
  assert.equal(view().message, undefined);
});

test('tabs closed as Tor is left don’t have the window go on to one that sleeps', () => {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const view = store.attachView(store.createView({ resume: true }));
  store.addTab(view, 'https://opened-yesterday.example/');
  const { id } = store.addTab(view, CLEAR);
  assert.equal(store.activeTabOf(view)?.id, id);
  store.closeTab(id, { goOn: false });
  assert.equal(store.activeTabOf(view), undefined);
});

test('Tor is left while an onion page is still loading: it doesn’t come after all', async () => {
  const { chromium, shell, view } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: 'chrome://newtab/', pendingUrl: ONION }, { id: 2, url: CLEAR }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  void shell.call('connection:set', { normal: 'direct' }, true);
  await until(() => chromium.proxy() === 'HOLD');
  // What is on its way is cut at the relay, and the tab goes elsewhere.
  await until(() => chromium.sent.at(-1).routes.normal.length === 0);
  assert.equal(chromium.proxy(), 'HOLD');
  assert.deepEqual(chromium.moved, [{ tab: 1, url: `${EXTENSION}held.html#${encodeURIComponent(ONION)}` }]);
  // One from a link in a page that stays, unknown until it is there.
  await wait(500);
  Object.assign(chromium.tabs[1], { url: ONION });
  await until(() => chromium.proxy() === 'SYSTEM');
  assert.deepEqual(chromium.moved.map(({ tab }) => tab), [1, 2]);
});

test('Tor is chosen again while a page doesn’t let go: back to Tor, never direct', async () => {
  const { chromium, shell, view } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: ONION }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  chromium.stays.add(1);
  const seen = new Set<string>();
  void shell.call('connection:set', { normal: 'direct' });
  await until(() => chromium.proxy() === 'HOLD');
  await done(shell.call('connection:set', { normal: 'tor' }));
  // The native host answers every plan.
  shell.hostEvents.status(up());
  chromium.stays.delete(1);
  for (let i = 0; i < 100; i++) seen.add(chromium.proxy()), await wait(20);
  assert.deepEqual([...seen], ['HOLD', 'RELAY'].filter((p) => seen.has(p)));
  assert.equal(chromium.proxy(), 'RELAY');
  assert.equal(chromium.local.connection.normal, 'tor');
});

test('Tor is chosen: open pages stop at once, WebRTC and prediction too, whether Tor comes or not', async () => {
  const { chromium, shell, view } = await start(direct, { before: (c) => c.tabs.push({ id: 1, url: CLEAR }, { id: 2, url: 'http://localhost:3000/' }) });
  await done(shell.call('connection:set', { normal: 'tor' }));
  assert.deepEqual([chromium.settings.webrtc, chromium.settings.prediction, chromium.proxy()], ['disable_non_proxied_udp', false, 'HOLD']);
  assert.deepEqual(chromium.moved, [{ tab: 1, url: `${EXTENSION}held.html#${encodeURIComponent(CLEAR)}` }]);
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  // A proxy beside the way changes nothing for open pages.
  chromium.tabs[0].url = CLEAR;
  await shell.call('connection:saveProxy', { name: 'Spare', kind: 'socks5', host: '192.0.2.1', port: 1080 }, null);
  assert.equal(chromium.proxy(), 'RELAY');
  assert.equal(chromium.moved.length, 1);
});

test('Direct is chosen while the native host doesn’t answer: it is direct', async () => {
  const { chromium, shell } = await start(tor);
  await done(shell.call('connection:set', { normal: 'direct' }));
  await until(() => chromium.proxy() === 'SYSTEM');
});

test('something that fails on the way doesn’t freeze what comes after', async () => {
  const { chromium, shell, context, view } = await start(tor);
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  context.broadcastState = () => {
    throw new Error('one page of the sidebar failed');
  };
  shell.hostEvents.status(up({ windows: 1 }));
  await wait(50);
  context.broadcastState = () => {};
  shell.hostEvents.gone('stopped');
  await until(() => chromium.proxy() === 'HOLD');
});

test('another extension takes the proxy while the relay is being asked for proof: stopped at once', async () => {
  const { chromium, shell } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: '' }) });
  chromium.hang = true;
  shell.hostEvents.status(up());
  await until(() => chromium.asked.length === 1);
  chromium.other.add('proxy');
  chromium.fire('proxy.onChange', { levelOfControl: 'controlled_by_other_extensions' });
  await wait(50);
  assert.equal(stopped(chromium, { url: CLEAR }), true);
  await wait(400);
  assert.equal(chromium.asked.length, 1, 'and nobody is shown the relay’s password again');
});

test('the shell starts without its rules too', async () => {
  for (const settings of [direct, tor]) {
    const chromium = standIn({ local: { connection: settings } });
    chromium.noRules = true;
    await load(chromium.globals).begun;
    assert.equal(chromium.proxy(), settings === tor ? 'HOLD' : 'SYSTEM');
  }
});

test('a tab that Chromium gives another number is still known', async () => {
  const { chromium, shell, view } = await start(tor, { before: (c) => c.tabs.push({ id: 1, url: CLEAR }) });
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready');
  chromium.fire('tabs.onReplaced', 9, 1);
  await until(() => !stopped(chromium, { url: CLEAR, tabId: 9 }));
});

test('in Direct there is no other way to open a private window through', async () => {
  const { chromium, shell } = await start(direct);
  await shell.call('newPrivateWindow');
  assert.deepEqual(chromium.called.filter(([method]) => method === 'openWindow'), []);
});

/** A private window's own Flecha, started on the relay's port. */
async function ownWindow(incognito = true) {
  const chromium = standIn({ incognito, session: { windowClaim: { password: 'relay-password' } } });
  chromium.own = { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 5555 }, bypassList: ['window.flecha.invalid', '<-loopback>'] } };
  chromium.windows.push({ id: 1 });
  const shell = load(chromium.globals);
  await shell.begun;
  shell.registerConnection({ broadcastState() {}, here: () => ({ windowId: 1 }), openSettings() {}, open() {}, closeTabs: async () => {}, preferences: () => ({}) });
  return { chromium, view: () => shell.connectionView('https://example.com/', 1) };
}

test('an extension that takes a Tor window’s proxy: what it says then is so', async () => {
  const { chromium, view } = await ownWindow();
  assert.equal(view().state, 'ready');
  assert.equal(stopped(chromium, { url: CLEAR }), false);
  chromium.other.add('proxy');
  chromium.fire('proxy.onChange', { levelOfControl: 'controlled_by_other_extensions' });
  await until(() => stopped(chromium, { url: CLEAR }));
  assert.match(view().message, /extension/);
  chromium.other.delete('proxy');
  chromium.fire('proxy.onChange', { levelOfControl: 'controllable_by_this_extension' });
  await until(() => !stopped(chromium, { url: CLEAR }));
});

test('a Tor window says when its last window closes, and which copy of the shell says so', async () => {
  const { chromium } = await ownWindow();
  assert.match(chromium.asked.at(-1)!.url, /\?windows=1&copy=private$/);
  chromium.windows.length = 0;
  chromium.fire('windows.onRemoved', 1);
  await until(() => /\?windows=0&copy=private$/.test(chromium.asked.at(-1)!.url));
  // The regular copy stays when the incognito one goes with its last window, and tells the native host by going on alone.
  assert.match((await ownWindow(false)).chromium.asked.at(-1)!.url, /copy=normal$/);
});

test('near an onion link Chromium doesn’t connect ahead, which would ask the DNS', async () => {
  const { chromium } = await start(direct);
  assert.equal('prediction' in chromium.settings, false);
  chromium.fire('onMessage', { type: 'flecha:onionLink' }, { id: 'abdiaepfgbbhdjaecjipmaailijaaide' }, () => {});
  await until(() => chromium.settings.prediction === false);
});

test('a page says so as soon as it shows an onion link, before the pointer gets there', async () => {
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../features/onionLinks.ts', import.meta.url))], bundle: true, format: 'iife', write: false, logLevel: 'silent' });
  const run = (hostname: string) => {
    const page = { links: false, said: 0, metas: [] as string[], change: () => {} };
    const chrome = { runtime: { sendMessage: async ({ type }: { type: string }) => void (type === 'flecha:onionLink' && page.said++) } };
    const document = { visibilityState: 'visible', addEventListener() {}, createElement: () => ({ httpEquiv: '', content: '', remove() {} }), head: { append: (meta: { httpEquiv: string; content: string }) => page.metas.push(`${meta.httpEquiv}: ${meta.content}`) }, querySelector: (selector: string) => (/\.onion/.test(selector) && page.links ? {} : null) };
    class MutationObserver {
      constructor(change: () => void) {
        page.change = change;
      }
      observe() {}
      disconnect() {}
    }
    new Function('chrome', 'document', 'window', 'location', 'MutationObserver', 'setTimeout', 'setInterval', outputFiles[0].text)(chrome, document, { addEventListener() {} }, { hostname }, MutationObserver, patient(setTimeout), patient(setInterval));
    return page;
  };
  const page = run('clear.example');
  page.change();
  await wait(20);
  assert.equal(page.said, 0);
  page.links = true;
  page.change();
  await until(() => page.said === 1);
  assert.deepEqual(page.metas, ['x-dns-prefetch-control: off']);
  assert.equal(run('secret.onion').said, 1, 'an onion page has links to itself');
});

test('the last window closes: the setting Chromium keeps for next time lets nothing out', async () => {
  const { chromium, shell, view } = await start(tor);
  shell.hostEvents.status(up());
  await until(() => view()?.state === 'ready' && chromium.proxy() === 'RELAY');
  chromium.fire('windows.onRemoved', 1);
  await until(() => chromium.proxy() === 'HOLD');
  chromium.fire('windows.onCreated', { id: 2 });
  await until(() => chromium.proxy() === 'RELAY');
});

test('no list keeps the onion sites opened', async () => {
  const { chromium } = await start(tor);
  for (const url of [ONION, `${EXTENSION}held.html#${encodeURIComponent(ONION)}`, `${EXTENSION}held.html?onion#${encodeURIComponent(ONION)}`]) chromium.fire('history.onVisited', { url });
  assert.equal(chromium.forgotten.length, 3);
  chromium.fire('history.onVisited', { url: CLEAR });
  assert.equal(chromium.forgotten.length, 3);
});

test('Check My Connection expects a Tor relay’s address only where Tor comes last', async () => {
  const vpn = { id: 'vpn', name: 'VPN', kind: 'socks5', host: '192.0.2.1', port: 1080 };
  const seen = { ip: '198.51.100.7', tor: false };
  const { shell } = await start({ normal: 'vpn', proxies: [{ ...vpn, overTor: true }] });
  assert.equal(addressVerdict(seen, shell.call('connection:route')).good, undefined, 'Tor, then VPN: the VPN’s');
  for (const settings of [tor, { normal: 'tor', torThrough: 'vpn', proxies: [vpn] }]) {
    const { shell } = await start(settings);
    assert.equal(addressVerdict(seen, shell.call('connection:route')).good, false, 'Tor last');
  }
});

test('changing a proxy without typing its password again keeps the password', async () => {
  const { chromium, shell } = await start(direct);
  // As it comes from a page: a message is JSON, where "nothing said" in a list is null.
  const save = (...args: unknown[]) => shell.call('connection:saveProxy', ...JSON.parse(JSON.stringify(args)));
  await save({ name: 'VPN', kind: 'socks5', host: '192.0.2.1', port: 1080, username: 'me' }, 'secret');
  const saved = () => chromium.local.connection.proxies[0];
  const secrets = () => chromium.called.filter(([method]) => method === 'setProxySecret').map(([, , secret]) => secret);
  assert.deepEqual([saved().hasSecret, secrets()], [true, ['secret']]);
  await save({ ...saved(), overTor: true }, undefined);
  assert.deepEqual([saved().overTor, saved().hasSecret, secrets()], [true, true, ['secret']]);
  await save(saved(), '');
  assert.deepEqual([saved().hasSecret, secrets()], [false, ['secret', undefined]], 'emptied');
});

test('the Archive, which the exports take along, keeps no onion site', () => {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const view = store.attachView(store.createView({ resume: true }));
  for (const url of [ONION, 'https://user@www.Secret.onion.:8080/a?b#c', 'https://clear.example/?from=secret.onion']) store.closeTab(store.addTab(view, url).id);
  assert.deepEqual(store.state.archive.map(({ url }) => url), ['https://clear.example/?from=secret.onion']);
});

// ---- direct windows, and the names of onion sites -------------------------------------------------

const alone = up({ relay: undefined, tor: { state: 'off', progress: 0 }, macProxy: false });
const DAY = 24 * 60 * 60_000;

test('direct: once macOS is known to have no proxy, onion names go nowhere, and that stays for the next start', async () => {
  const { chromium, shell } = await start(direct);
  await until(() => chromium.sent.length);
  assert.equal(chromium.sent.at(-1).watchMacProxy, true, 'the native host is asked');
  assert.equal(chromium.proxy(), 'SYSTEM', 'nobody knows yet');
  shell.hostEvents.status(alone);
  await until(() => chromium.proxy() === 'ONION NOWHERE');
  assert.ok(shell.hostEvents.plan(), 'the native host stays, to see macOS’s come');
  // No password is shown to a port that isn't the relay's, and nothing else changes.
  shell.hostEvents.status({ ...up(), windows: 1, macProxy: false });
  await wait(50);
  assert.deepEqual([chromium.asked, chromium.settings.prediction, shell.call('connection:route').state], [[], undefined, 'ready']);
  chromium.fire('windows.onRemoved', 1);
  await wait(50);
  assert.equal(chromium.proxy(), 'ONION NOWHERE');
});

test('direct: Flecha starts with what the last run left, and gives it up if nobody says it may stay', async (t) => {
  const { ONION_NOWHERE } = await import('../../shared/connection.ts');
  const { chromium, shell } = await start(direct, { kept: ONION_NOWHERE });
  await wait(50);
  assert.equal(chromium.proxy(), 'ONION NOWHERE', 'from the first page on');
  // No Tor on this computer any more, or it can't be told.
  shell.hostEvents.status({ ...alone, macProxy: null });
  await until(() => chromium.proxy() === 'SYSTEM');
  assert.equal(shell.hostEvents.plan(), undefined, 'the native host needn’t stay');
  // One that never says a word of it: an older one, or none.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const quiet = standIn({ kept: ONION_NOWHERE, local: { connection: direct } });
  const other = new Function('chrome', 'fetch', 'navigator', 'setTimeout', 'setInterval', `${outputFiles[0].text}; return shell;`)(quiet.globals.chrome, quiet.globals.fetch, quiet.globals.navigator, setTimeout, patient(setInterval));
  await other.begun;
  other.registerConnection({ broadcastState() {} }).attach({ send() {}, running: () => true, call: async () => ({}) });
  other.hostEvents.status({ ...alone, macProxy: undefined });
  t.mock.timers.tick(9_000);
  assert.ok(other.hostEvents.plan());
  t.mock.timers.tick(1_000);
  t.mock.timers.reset();
  await until(() => quiet.proxy() === 'SYSTEM');
  assert.equal(other.hostEvents.plan(), undefined);
});

test('direct: a proxy set in macOS is never replaced, nor for a month one that comes and goes', async () => {
  const { chromium, shell } = await start(direct);
  shell.hostEvents.status(alone);
  await until(() => chromium.proxy() === 'ONION NOWHERE');
  shell.hostEvents.status({ ...alone, macProxy: true });
  await until(() => chromium.proxy() === 'SYSTEM');
  shell.hostEvents.status(alone);
  await wait(50);
  assert.equal(chromium.proxy(), 'SYSTEM', 'it may be back as Flecha starts');
  for (const [days, proxy] of [[29, 'SYSTEM'], [31, 'ONION NOWHERE']] as const) {
    const later = await start(direct, { local: { macProxySeen: Date.now() - days * DAY } });
    later.shell.hostEvents.status(alone);
    await wait(50);
    assert.equal(later.chromium.proxy(), proxy, `${days} days on`);
  }
});

test('direct: an extension that sets proxies, a VPN’s say, finds the setting free', async () => {
  const { chromium, shell } = await start(direct);
  shell.hostEvents.status(alone);
  await until(() => chromium.proxy() === 'ONION NOWHERE');
  chromium.extensions = [{ id: 'vpn', enabled: true, permissions: ['storage', 'proxy'] }];
  chromium.fire('management.onInstalled', chromium.extensions[0]);
  await until(() => chromium.proxy() === 'SYSTEM');
  chromium.extensions[0].enabled = false;
  chromium.fire('management.onDisabled', chromium.extensions[0]);
  await until(() => chromium.proxy() === 'ONION NOWHERE');
  // The one that has it already keeps it, and pages aren't held for it: they go as that one says.
  chromium.other.add('proxy');
  chromium.fire('proxy.onChange', { levelOfControl: 'controlled_by_other_extensions' });
  await wait(50);
  assert.deepEqual([shell.call('connection:route').state, ruledOut(chromium.rules, { url: CLEAR })], ['ready', false]);
});

test('Tor chosen and left again: the relay, then back to onion names that go nowhere', async () => {
  const { chromium, shell } = await start(direct);
  shell.hostEvents.status(alone);
  await until(() => chromium.proxy() === 'ONION NOWHERE');
  void shell.call('connection:set', { normal: 'tor' });
  await until(() => chromium.proxy() === 'HOLD');
  shell.hostEvents.status(up({ macProxy: false }));
  await until(() => chromium.proxy() === 'RELAY');
  await done(shell.call('connection:set', { normal: 'direct' }));
  await until(() => chromium.proxy() === 'ONION NOWHERE');
});

test('an onion link from another app ends on Flecha’s own page, at the address it was given', async () => {
  const { chromium } = await start(direct);
  chromium.tabs = [{ id: 1, url: ONION }];
  chromium.fire('onBeforeNavigate', { tabId: 1, frameId: 0, url: ONION });
  // Chromium tries https by itself. Stopped by the rule it goes no further; where the proxy isn't there it goes on to http.
  chromium.fire('onErrorOccurred', { tabId: 1, frameId: 0, url: ONION.replace('http:', 'https:'), error: 'net::ERR_PROXY_CONNECTION_FAILED' });
  await wait(50);
  assert.deepEqual(chromium.moved, []);
  chromium.fire('onErrorOccurred', { tabId: 1, frameId: 0, url: ONION.replace('http:', 'https:'), error: 'net::ERR_BLOCKED_BY_CLIENT' });
  await until(() => chromium.moved.length);
  assert.deepEqual(chromium.moved, [{ tab: 1, url: `${EXTENSION}held.html#${encodeURIComponent(ONION)}` }]);
});

/** What the shell answers a proxy that asks for a login; undefined while it hasn't. */
function login(chromium: StandIn, port: number, requestId: string, more: object = {}) {
  return new Promise<any>((resolve) => chromium.fire('onAuthRequired', { isProxy: true, challenger: { host: '127.0.0.1', port }, requestId, ...more }, resolve));
}

test('the relay’s password goes to the relay alone, and another proxy on this computer keeps its own login', async () => {
  const beside = await start(direct);
  assert.deepEqual(await login(beside.chromium, 3128, 'a'), {});
  const { chromium, shell } = await start(tor);
  shell.hostEvents.status(up());
  assert.deepEqual(await login(chromium, 5555, 'a'), { authCredentials: { username: 'flecha', password: 'relay-password' } });
  // Refused once, it is refused for good.
  assert.deepEqual(await login(chromium, 5555, 'a'), { cancel: true });
  assert.deepEqual(await login(chromium, 3128, 'b'), {});
  // A site that asks, on the very same port, and a proxy elsewhere.
  assert.deepEqual(await login(chromium, 5555, 'c', { isProxy: false }), {});
  assert.deepEqual(await login(chromium, 5555, 'd', { challenger: { host: 'proxy.example', port: 5555 } }), {});
});

test('a Tor window’s own page says why an address of this computer doesn’t open', async () => {
  const { chromium } = await ownWindow();
  chromium.fire('onErrorOccurred', { tabId: 1, frameId: 0, url: 'http://localhost:3000/', error: 'net::ERR_EMPTY_RESPONSE' });
  await until(() => chromium.moved.length);
  assert.equal(chromium.moved[0].url, `${EXTENSION}held.html?failed#${encodeURIComponent('http://localhost:3000/')}`);
});

test('only Flecha’s own pages can give commands, not a content script in a site', async () => {
  const { chromium, shell } = await start(direct);
  const ran: string[] = [];
  shell.handle({ poke: (from: string) => void ran.push(from) });
  shell.listen(Promise.resolve());
  const connect = async (from: string, sender: object) => {
    let gone = false;
    const heard = new Set<(message: unknown) => void>();
    const on = { addListener: (fn: any) => void heard.add(fn), removeListener: (fn: any) => void heard.delete(fn) };
    chromium.fire('onConnect', { name: 'flecha', sender: { id: 'abdiaepfgbbhdjaecjipmaailijaaide', ...sender }, onMessage: on, onDisconnect: { addListener() {} }, postMessage() {}, disconnect: () => (gone = true) });
    await wait(5);
    for (const fn of heard) fn({ type: 'cmd', name: 'poke', args: [from] });
    return !gone;
  };
  // A window's frame page is in no tab; the new tab page is known by its origin, whatever its address says.
  assert.equal(await connect('frame', { url: `${EXTENSION}window.html?window=1` }), true);
  assert.equal(await connect('new tab', { url: 'chrome://newtab/', origin: EXTENSION.slice(0, -1), tab: { id: 1 } }), true);
  assert.equal(await connect('site', { url: 'https://evil.example/', origin: 'https://evil.example', tab: { id: 1 } }), false);
  assert.equal(await connect('look-alike', { url: `https://evil.example/${EXTENSION}`, origin: 'null', tab: { id: 1 } }), false);
  assert.equal(await connect('nobody', {}), false);
  assert.equal(await connect('another extension', { id: 'x', url: `${EXTENSION}window.html` }), false);
  assert.deepEqual(ran, ['frame', 'new tab']);
});
