/** When a big file may come through several connections, against a stand-in Chromium: only while pages go direct. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { standIn, type StandIn } from './fixtures/standInChrome.ts';

const contents = "export * from './connection'; export * from './fastDownloads'; export { call } from './hub';";
const { outputFiles } = await build({ stdin: { contents, resolveDir: fileURLToPath(new URL('..', import.meta.url)) }, bundle: true, platform: 'browser', format: 'iife', globalName: 'shell', write: false, logLevel: 'silent' });
const patient = (timer: typeof setTimeout | typeof setInterval) => (work: () => void, ms = 0) => timer(work, ms | 0).unref();
const event = { addListener() {}, removeListener() {}, hasListener: () => false };

/** What Settings is told is in the way, with pages going this way. */
async function inTheWay(normal: string, before?: (proxy: any) => void) {
  const { globals }: StandIn = standIn({ local: { connection: { normal, proxies: [] } } });
  const { chrome, fetch, navigator } = globals as any;
  chrome.downloads = { search: async () => [], onChanged: event };
  Object.assign(chrome.webRequest, { onSendHeaders: event, onResponseStarted: event });
  before?.(chrome.proxy.settings);
  const shell = new Function('chrome', 'fetch', 'navigator', 'setTimeout', 'setInterval', `${outputFiles[0].text}; return shell;`)(chrome, fetch, navigator, patient(setTimeout), patient(setInterval));
  await shell.begun;
  const store = { state: { tabs: {}, fastDownloads: false }, onChange() {} };
  shell.registerFastDownloads({ store, call: async (method: string) => (method === 'readNetwork' ? { connections: [] } : true) });
  return (await shell.call('settings:connections')).inTheWay;
}

test('a big file only comes through several connections while pages go direct', async () => {
  assert.equal(await inTheWay('direct'), undefined);
  assert.equal(await inTheWay('tor'), 'proxy');
});

test('a proxy setting of Flecha’s own that is only about a few names isn’t in the way, another extension’s is', async () => {
  const script = { mode: 'pac_script', pacScript: { data: 'var kept', mandatory: true } };
  assert.equal(await inTheWay('direct', (proxy) => (proxy.get = async () => ({ value: script, levelOfControl: 'controlled_by_this_extension' }))), undefined);
  assert.equal(await inTheWay('direct', (proxy) => (proxy.get = async () => ({ value: script, levelOfControl: 'controlled_by_other_extensions' }))), 'proxy');
});
