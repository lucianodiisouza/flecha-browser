/** Research by agents: few pages of a site at a time, checks left alone, and what a search found. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { agentSearch, inTurn, resultUrl, searchAnswer, searchRequest, searchResults, verdict, webPages, within, type PageRead } from '../lib/agentResearch.ts';

test('web addresses only, each once', () => {
  assert.deepEqual(webPages(['https://a.test', ' https://a.test/ ', 'http://b.test/x', 'file:///etc/passwd', 'javascript:1', 'chrome://settings', 'a.test', 5]), ['https://a.test/', 'http://b.test/x']);
});

/** Runs pages against a clock of its own, each taking `takes` ms. */
async function clocked(pages: string[], takes: number, options: { over?: (now: number) => boolean } = {}) {
  let now = 0;
  const timers: Array<{ at: number; done: () => void }> = [];
  const wait = (ms: number) => new Promise<void>((done) => void timers.push({ at: now + ms, done }));
  const log: Array<{ url: string; from: number; to: number }> = [];
  let ended = false;
  const all = inTurn(pages, async (url) => {
    const entry = { url, from: now, to: Infinity };
    log.push(entry);
    await wait(takes);
    entry.to = now;
    if (url.includes('fails')) throw new Error('no');
  }, { wait, now: () => now, over: () => !!options.over?.(now) }).then(() => (ended = true));
  while (!ended) {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift();
    if (next) (now = Math.max(now, next.at)), next.done();
  }
  await all;
  const most = (of: (url: string) => boolean) => Math.max(...log.map((a) => log.filter((b) => of(b.url) && b.from <= a.from && b.to > a.from).length));
  return { log, now, most };
}

test('six pages at a time, two of a site, with a pause between those', async () => {
  const pages = [...Array.from({ length: 10 }, (_, i) => `https://one.test/${i}`), ...Array.from({ length: 10 }, (_, i) => `https://s${i}.test/`)];
  const { log, most } = await clocked(pages, 2000);
  assert.equal(log.length, 20);
  assert.equal(most(() => true), 6);
  assert.equal(most((url) => url.includes('one.test')), 2);
  const starts = log.filter((l) => l.url.includes('one.test')).map((l) => l.from);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 700, `${starts[i]} after ${starts[i - 1]}`);
  // One slow site doesn't hold the others up.
  assert.ok(Math.max(...log.filter((l) => !l.url.includes('one.test')).map((l) => l.from)) < Math.max(...starts));
});

test('a page that fails doesn’t stop the rest, and nothing starts once it is over', async () => {
  assert.equal((await clocked(['https://fails.test/', 'https://b.test/'], 100)).log.length, 2);
  const { log } = await clocked(Array.from({ length: 30 }, (_, i) => `https://s${i}.test/`), 1000, { over: (now) => now >= 1500 });
  assert.equal(log.length, 12);
});

test('a site that has had enough is told from a page to read', () => {
  const page = (more: Partial<PageRead>): PageRead => ({ title: '', url: 'https://a.test/', status: 200, text: 'x'.repeat(3000), check: false, ...more });
  assert.equal(verdict(page({})), 'read');
  assert.equal(verdict(page({ status: 0 })), 'read');
  assert.equal(verdict(page({ status: 429 })), 'busy');
  assert.equal(verdict(page({ check: true, text: 'Verify you are human' })), 'check');
  assert.equal(verdict(page({ check: true, status: 403 })), 'check');
  // A contact form with a CAPTCHA under a long article.
  assert.equal(verdict(page({ check: true })), 'read');
  assert.equal(verdict(page({ status: 404 })), 'refused');
  assert.equal(verdict(page({ text: '' })), 'empty');
});

test('results lead where they say, not to the engine', () => {
  assert.equal(resultUrl('https://www.google.com/url?q=https://a.test/x&sa=U'), 'https://a.test/x');
  assert.equal(resultUrl('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fa.test%2Fx&rut=1'), 'https://a.test/x');
  assert.equal(resultUrl(`https://www.bing.com/ck/a?!&&p=1&u=a1${Buffer.from('https://a.test/?q=é').toString('base64url')}&ntb=1`)?.startsWith('https://a.test/?q='), true);
  assert.equal(resultUrl('https://www.google.com/url?q=javascript:alert(1)'), undefined);
  assert.equal(resultUrl('javascript:alert(1)'), undefined);
  const found = [
    { title: 'Images', url: 'https://www.google.com/search?tbm=isch', snippet: '' },
    { title: 'A  page', url: 'https://a.test/', snippet: 'A page\nhttps://a.test › docs\nWhat it is about.' },
    { title: 'A page again', url: 'https://a.test/', snippet: '' },
    { title: 'B', url: 'https://b.test/', snippet: '' },
  ];
  assert.deepEqual(searchResults(found, 'https://www.google.com/search?q=x', 5), [
    { title: 'A page', url: 'https://a.test/', snippet: 'What it is about.' },
    { title: 'B', url: 'https://b.test/', snippet: '' },
  ]);
  assert.equal(searchResults(found, 'https://www.google.com/search?q=x', 1).length, 1);
});

test('a search service: its request and its answer', () => {
  const brave = agentSearch('brave', ' BSAabc_def-1234567 ')!;
  assert.deepEqual(brave, { service: 'brave', key: 'BSAabc_def-1234567' });
  const request = searchRequest(brave, 'a & b', 50);
  assert.equal(request.url, 'https://api.search.brave.com/res/v1/web/search?q=a%20%26%20b&count=20');
  assert.ok(!request.url.includes('BSA'));
  assert.deepEqual(agentSearch('searxng', 'search.test/'), { service: 'searxng', url: 'https://search.test' });
  assert.equal(searchRequest(agentSearch('searxng', 'http://localhost:8080/searx/')!, 'q', 5).url, 'http://localhost:8080/searx/search?q=q&format=json');
  for (const bad of [['brave', 'a key'], ['brave', ''], ['searxng', ''], ['searxng', 'file:///x'], ['google', 'x'], ['', undefined]]) assert.equal(agentSearch(bad[0], bad[1]), undefined);
  assert.deepEqual(searchAnswer({ web: { results: [{ title: 'A', url: 'https://a.test/', description: 'the <strong>a</strong> page' }, { title: 'x', url: 'data:x' }] } }, 5), [{ title: 'A', url: 'https://a.test/', snippet: 'the a page' }]);
  assert.deepEqual(searchAnswer({ results: [{ title: 'B', url: 'https://b.test/', content: 'b' }] }, 5), [{ title: 'B', url: 'https://b.test/', snippet: 'b' }]);
  for (const odd of [undefined, null, 'x', { web: null }, { results: 5 }]) assert.deepEqual(searchAnswer(odd, 5), []);
});

test('a page that hangs is given up on in time, and what comes late is handed over', async () => {
  assert.equal(await within(Promise.resolve(1), Date.now() + 1000), 1);
  await assert.rejects(within(Promise.reject(new Error('no')), Date.now() + 1000), /no/);
  await assert.rejects(within(new Promise(() => {}), Date.now() + 20), /too long/);
  let late: unknown;
  await assert.rejects(within(new Promise((r) => setTimeout(r, 40, 'tab')), Date.now() + 10, (value) => (late = value)), /too long/);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(late, 'tab');
});

// Its imports have no .ts, which only a bundler finds.
const bundle = await build({ entryPoints: [fileURLToPath(new URL('../agentResearch.ts', import.meta.url))], bundle: true, format: 'esm', write: false });
const { researchTools } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const research = (more: object) => {
  const open = new Set<string>();
  let next = 0;
  const tools = researchTools({
    engine: () => 'duckduckgo',
    service: () => undefined,
    open: async (url: string) => (open.add(url), { tabId: url, chromeId: next++ }),
    close: (tabId: string) => void open.delete(tabId),
    evaluate: () => new Promise(() => {}),
    ...more,
  });
  return { tools, open };
};
const run = { stopped: () => false, note: () => {}, opens: () => {} };

test('hanging pages neither hold a call up nor keep their tabs', async () => {
  const { tools, open } = research({});
  const before = Date.now();
  const [pages, search] = await Promise.all([tools.read_pages({ urls: ['https://a.test/', 'https://b.test/'], timeoutMs: 100 }, run), tools.web_search({ queries: ['x', 'y'], timeoutMs: 100 }, run)]);
  assert.ok(Date.now() - before < 3000);
  assert.deepEqual([pages.isError, search.isError, open.size], [true, true, 0]);
});

test('a tab that opens too late is closed', async () => {
  let shut: string | undefined;
  const { tools } = research({ open: () => new Promise((r) => setTimeout(r, 60, { tabId: 't', chromeId: 1 })), close: (id: string) => (shut = id) });
  await tools.read_pages({ urls: ['https://a.test/'], timeoutMs: 20 }, run);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(shut, 't');
});
