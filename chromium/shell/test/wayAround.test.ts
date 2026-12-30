/** What would leave Flecha by another way than its pages take, against a stand-in Chromium: Safari, the native host's downloads, torrent apps, site copies. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { standIn, type StandIn } from './fixtures/standInChrome.ts';

const contents = ['./connection', './features/drmSites', './features/subtitles', './torrents', './siteCopy', './siteIcons', './models', './features/unsafeSites', './phones'].map((file) => `export * from '${file}';`).join('\n');
const { outputFiles } = await build({ stdin: { contents: `${contents}\nexport { call, listen } from './hub';`, resolveDir: fileURLToPath(new URL('..', import.meta.url)) }, bundle: true, platform: 'browser', format: 'iife', globalName: 'shell', write: false, logLevel: 'silent' });
const patient = (timer: typeof setTimeout | typeof setInterval) => (work: () => void, ms = 0) => timer(work, ms | 0).unref();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: () => unknown, ms = 5000) {
  for (const deadline = Date.now() + ms; !what(); await wait(10)) if (Date.now() > deadline) throw new Error(`never: ${what}`);
}

/** Whatever these modules touch beyond the stand-in: events nobody fires, and calls that answer nothing. */
function lenient(part: any): any {
  return new Proxy(part, {
    get: (has, name) => {
      if (name in has || typeof name === 'symbol' || name === 'then') return typeof has[name] === 'object' && has[name] ? lenient(has[name]) : has[name];
      return lenient(Object.assign(async () => undefined, { addListener() {}, removeListener() {}, hasListener: () => false }));
    },
  });
}

const HELD = 'https://films.example/watch';
const direct = { normal: 'direct', proxies: [] };
const tor = { normal: 'tor', proxies: [] };
const up = { relay: { port: 5555, password: 'p' }, tor: { state: 'on', progress: 100 }, problems: {} };

async function start(connection: object, { before, incognito, tailscale }: { before?(c: StandIn): void; incognito?: boolean; tailscale?: object } = {}) {
  const chromium = standIn({ incognito, local: { connection, tailscale }, session: { windowClaim: { password: 'relay-password' } } });
  before?.(chromium);
  const { chrome, fetch, navigator } = chromium.globals as any;
  /** What went to a native host of its own, and to a page. */
  const posted: any[] = [];
  const heard: any[] = [];
  chrome.downloads = { search: async () => [] };
  chrome.i18n = { getUILanguage: () => 'en-US' };
  chrome.runtime.connectNative = () => ({ postMessage: (message: any) => void posted.push(message), disconnect() {}, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } });
  const shell = new Function('chrome', 'fetch', 'navigator', 'setTimeout', 'setInterval', `${outputFiles[0].text}; return shell;`)(lenient(chrome), fetch, navigator, patient(setTimeout), patient(setInterval));
  await shell.begun;
  const registered = shell.registerConnection({ broadcastState() {}, here: () => ({ windowId: 1, chromeId: 1 }), openSettings() {}, open() {}, closeTabs: async () => {}, preferences: () => ({}) });
  if (!incognito) registered.attach({ send() {}, running: () => true, call: async () => ({}) });
  shell.listen(Promise.resolve());
  const own = { addListener() {}, removeListener() {} };
  chromium.fire('onConnect', { name: 'flecha', sender: { id: chrome.runtime.id, url: chrome.runtime.getURL('window.html?window=1') }, onMessage: own, onDisconnect: own, postMessage: (message: any) => void heard.push(message), disconnect() {} });
  await wait(5);
  return { chromium, shell, posted, heard, said: (name: string) => heard.filter((message) => message.name === name).map(({ args }) => args[0]) };
}
/** A Store of nothing but these settings. */
const store = (state: object) => ({ state: { tabs: {}, ...state }, onChange() {}, setTorrents() {}, setSubtitles() {} });

test('streaming sites open in Safari by themselves only while pages go direct, as Safari does', async () => {
  for (const [connection, goes] of [[direct, true], [tor, false]] as const) {
    const { chromium, shell } = await start(connection, { before: (c) => c.tabs.push({ id: 1, url: 'https://example.com/' }) });
    const safari: string[] = [];
    const nothing = () => undefined;
    shell.registerDrmSites({ store: store({ openDrmInSafari: true, drmHosts: ['films.example'] }), incognito: false, relayed: shell.isRelayed, openInSafari: async (url: string) => void safari.push(url), flechaTabId: nothing, close: nothing, agentTabId: nothing, notice: nothing, flash: nothing });
    chromium.fire('onBeforeNavigate', { tabId: 1, frameId: 0, url: HELD });
    await wait(30);
    assert.deepEqual(safari, goes ? [HELD] : []);
  }
});

test('a subtitles model isn’t downloaded around the connection: the native host would fetch it directly', async () => {
  const get = async (connection: object, incognito = false) => {
    const { shell, posted, said } = await start(connection, { incognito });
    shell.registerSubtitles({ store: store({}), view: () => ({}), broadcastState() {}, liveTabId: () => undefined });
    shell.call('subtitles:download', 'base');
    await wait(5);
    return { asked: posted.some(({ ask }) => ask?.op === 'download'), said: said('subtitles:download').at(-1) };
  };
  assert.equal((await get(direct)).asked, true);
  // Before Tor is there as well, and in the incognito windows it closes.
  for (const incognito of [false, true]) {
    const { asked, said } = await get(tor, incognito);
    assert.equal(asked, false);
    assert.equal(said.problem, 'download');
    assert.match(said.detail, /not through Tor/);
  }
});

test('a torrent app downloads by its own connection: the question says so', async () => {
  for (const [connection, around] of [[direct, undefined], [tor, 'Tor']] as const) {
    const { shell, said } = await start(connection);
    shell.registerTorrents({ store: store({ torrents: { app: 'system' } }), host: {}, window: () => 1, flash() {} });
    shell.call('torrents:magnet', `magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=Something`);
    assert.equal(said('torrents:ask')[0].around, around);
  }
});

test('a site isn’t saved while the connection isn’t there, not even one whose page only waits', async () => {
  const { shell, said } = await start(tor);
  let opened = 0;
  shell.registerSiteCopy({ host: () => ({ keep: () => () => undefined, call: async () => ({}) }), page: () => ({ chromeId: 1, url: HELD, title: '' }), openTab: async () => (opened++, Promise.reject(new Error('far enough'))), closeTab() {} });
  shell.call('saveSite', { scope: 'page' });
  await wait(5);
  assert.equal(opened, 0);
  assert.match(said('flash')[0], /connection isn’t ready/);
  shell.hostEvents.status(up);
  await until(() => shell.connectionView(HELD, 1)?.state === 'ready');
  shell.call('saveSite', { scope: 'page' });
  await until(() => opened);
});

test('tabs that sleep stay asleep when the way changes: they have no connection along the old one', async () => {
  const { chromium, shell } = await start(direct, { before: (c) => c.tabs.push({ id: 1, url: HELD }, { id: 2, url: HELD, discarded: true } as StandIn['tabs'][0]) });
  await shell.call('connection:set', { normal: 'tor' });
  assert.deepEqual([...new Set(chromium.moved.map(({ tab }) => tab))], [1]);
});

test('icons that wait their turn aren’t fetched any more once pages go through Tor', async () => {
  const { chromium, shell } = await start(direct);
  let may = true;
  const icons = new shell.SiteIcons(() => {}, () => may);
  chromium.asked.length = 0;
  await icons.want(Array.from({ length: 12 }, (_, i) => `site${i}.example`));
  may = false;
  await wait(30);
  assert.deepEqual([...new Set(chromium.asked.map(({ url }) => new URL(url).host))], ['site0.example', 'site1.example', 'site2.example', 'site3.example']);
});

test('a private window can’t reach the models on this computer, and says that rather than that they aren’t running', async () => {
  const { shell } = await start(direct, { incognito: true, before: (c) => (c.own = { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: 5555 }, bypassList: ['window.flecha.invalid', '<-loopback>'] } }) });
  await assert.rejects(shell.listModels(), /private window/);
  await assert.rejects((await start(direct)).shell.listModels(), /isn’t running/);
});

test('a phone has a network of its own: a page that is open through Tor stays here, and scrcpy isn’t fetched around it', async () => {
  for (const [connection, goes] of [[direct, true], [tor, false]] as const) {
    const { shell, said, chromium } = await start(connection, { before: (c) => c.tabs.push({ id: 1, url: 'https://example.com/', active: true } as StandIn['tabs'][0]) });
    const asked: string[] = [];
    shell.registerPhones({ host: async (method: string) => void asked.push(method), open: (url: string) => void chromium.tabs.push({ id: 2, url }) });
    shell.call('openOnPhone');
    await wait(20);
    assert.deepEqual([said('flash').some((text) => /stays here/.test(text)), chromium.tabs.length], goes ? [false, 2] : [true, 1]);
    if (goes) await shell.call('phones:fetch-scrcpy');
    else assert.throws(() => shell.call('phones:fetch-scrcpy'), /Tor doesn’t cover/);
    assert.deepEqual(asked, goes ? ['fetchScrcpy'] : []);
  }
});

test('a site of the private network isn’t saved, and that is what is said', async () => {
  const { shell, said } = await start(direct, { tailscale: { on: true, way: 'mac', spaces: {} } });
  shell.registerSiteCopy({ host: () => undefined, page: () => ({ chromeId: 1, url: 'http://nas/', title: '' }), openTab: async () => assert.fail('no tab for it'), closeTab() {} });
  shell.call('saveSite', { scope: 'page' });
  await wait(5);
  assert.match(said('flash')[0], /private network/);
});

test('the lists of dangerous sites are asked for only once the connection is there, and again soon', async () => {
  const soon: string[] = [];
  const alarms = { get: async () => ({}), create: async (name: string) => void soon.push(name), onAlarm: { addListener() {} } };
  const before = ({ globals }: StandIn) => {
    const { chrome } = globals as any;
    chrome.alarms = alarms;
    chrome.declarativeNetRequest.getDynamicRules = async () => [];
  };
  const asked = (chromium: StandIn) => chromium.asked.filter(({ url }) => url.includes('malware-filter'));
  const waiting = await start(tor, { before });
  waiting.shell.setUnsafeSites(true);
  await wait(30);
  assert.deepEqual(asked(waiting.chromium), []);
  assert.deepEqual(soon, ['flecha-unsafe-sites-soon']);
  const { chromium, shell } = await start(direct, { before });
  shell.setUnsafeSites(true);
  await until(() => asked(chromium).length);
});
