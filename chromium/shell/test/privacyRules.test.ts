/** Privacy for every day, as the rules Chromium gets. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
async function load(file: string) {
  const outfile = path.join(dir, `${path.basename(file)}.cjs`);
  await build({ entryPoints: [fileURLToPath(new URL(file, import.meta.url))], bundle: true, platform: 'node', format: 'cjs', outfile });
  return (await import(pathToFileURL(outfile).href)).default;
}
const { needsHttps, privacyRules } = await load('../lib/privacyRules.ts');

/** Where a page load goes, as Chromium applies the rules: the matching one of the highest priority. */
function open(address: string, settings: object, plain: string[] = []): string {
  const url = new URL(address);
  const within = (d: string) => url.hostname === d || url.hostname.endsWith(`.${d}`);
  const [rule] = privacyRules(settings, plain)
    .filter((r: any) => ['allow', 'upgradeScheme'].includes(r.action.type))
    .filter(({ condition: c }: any) => !c.regexFilter || new RegExp(c.regexFilter, 'i').test(address))
    .filter(({ condition: c }: any) => !c.urlFilter || (assert.equal(c.urlFilter, '|http://'), address.startsWith('http://')))
    .filter(({ condition: c }: any) => !c.excludedRequestDomains?.some(within))
    .sort((a: any, b: any) => b.priority - a.priority);
  return rule?.action.type === 'upgradeScheme' ? address.replace(/^http:/, 'https:') : address;
}

test('nothing is on by itself', () => {
  assert.deepEqual(privacyRules(undefined), []);
  assert.deepEqual(privacyRules({}), []);
});

test('HTTPS only leaves alone what has no https to offer', () => {
  const on = { httpsOnly: true };
  assert.equal(open('http://example.com/a', on), 'https://example.com/a');
  assert.equal(open('http://example.com:8080/a', on), 'https://example.com:8080/a');
  for (const address of ['http://localhost:3000/', 'http://app.localhost/', 'http://192.168.1.1/', 'http://[::1]:80/', 'http://router/', 'http://nas.local/', 'http://abc.onion/', 'http://x.home.arpa/']) {
    assert.equal(open(address, on), address);
    assert.equal(needsHttps(address, on, []), false, address);
  }
  assert.equal(needsHttps('http://example.com/a', on, []), true);
  // A site let through stays so, and only that one.
  assert.equal(open('http://old.example.com/', on, ['old.example.com']), 'http://old.example.com/');
  assert.equal(needsHttps('http://old.example.com/', on, ['old.example.com']), false);
  assert.equal(open('http://bold.example.com/', on, ['old.example.com']), 'https://bold.example.com/');
  assert.equal(needsHttps('http://example.com/a', {}, []), false);
});

test('a site that sends the cleaned address back to one with trackers opens there, and not in a circle', async () => {
  (globalThis as any).chrome = { extension: {} };
  const { cleanPage } = await load('../features/privacy.ts');
  const dirty = 'https://shop.example/?a=1&utm_source=mail';
  assert.deepEqual(cleanPage({ url: dirty, method: 'GET', requestId: '1' }), { redirectUrl: 'https://shop.example/?a=1' });
  assert.equal(cleanPage({ url: 'https://shop.example/?a=1', method: 'GET', requestId: '1' }), undefined);
  assert.equal(cleanPage({ url: dirty, method: 'GET', requestId: '1' }), undefined);
  assert.ok(cleanPage({ url: dirty, method: 'GET', requestId: '2' }));
});

test('two sites under one registry aren’t one site', async () => {
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../features/referrerPage.ts', import.meta.url))], bundle: true, format: 'iife', write: false });
  const seen = (from: string, at: string) => {
    const document = { referrer: from };
    new Function('document', 'location', outputFiles[0].text)(document, { hostname: at });
    return document.referrer;
  };
  assert.equal(seen('https://one.co.uk/', 'two.co.uk'), '');
  assert.equal(seen('https://www.one.co.uk/', 'one.co.uk'), 'https://www.one.co.uk/');
});

test('rules have numbers of their own, and headers change where they should', () => {
  const rules = privacyRules({ gpc: true, trimReferrer: true, cleanUrls: true, httpsOnly: true }, ['a.example']);
  assert.equal(new Set(rules.map((r: any) => r.id)).size, rules.length);
  assert.ok(rules.every((r: any) => r.id >= 9100 && r.id < 9110));
  const gpc = rules.find((r: any) => r.action.requestHeaders?.[0].header === 'sec-gpc');
  assert.deepEqual(gpc.action.requestHeaders, [{ header: 'sec-gpc', operation: 'set', value: '1' }]);
  const referrer = rules.find((r: any) => r.action.requestHeaders?.[0].header === 'referer');
  assert.equal(referrer.condition.domainType, 'thirdParty');
  // An exception of a higher priority would keep the headers as they are.
  assert.ok(rules.filter((r: any) => r.action.type === 'allow').every((r: any) => r.priority < gpc.priority && r.priority < referrer.priority));
});
