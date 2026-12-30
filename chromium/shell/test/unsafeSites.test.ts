/** Dangerous sites: reading the lists, and which addresses they are about. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { privacyRules } from '../lib/privacyRules.ts';
import { allowRule, dangerOf, domainsOf, parseUnsafeList, plausible, textUpTo, unsafeRules, UNSAFE_RULES } from '../lib/unsafeSites.ts';

const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../lib/tailnetRules.ts', import.meta.url))], bundle: true, format: 'iife', globalName: 'rules', write: false, logLevel: 'silent' });
const { refusals } = new Function(`${outputFiles[0].text}; return rules;`)() as typeof import('../lib/tailnetRules');

const LIST = `! Title: Phishing URL Blocklist
# another way to say it
bad.test
||worse.test^$all
1.2.3.4
||docs.shared.test/forms/d/abc/viewform^$all
||docs.shared.test/x?id=1&amp;b=2^$all
||pages.shared.test/evil/^$all
||port.test:8080^$all
||root.test/^$all
com
||*^$all
||^$all

`;
const lists = { phishing: parseUnsafeList(LIST), malware: parseUnsafeList('virus.test\n') };

test('hosts and pages are read, and what would block the web is left out', () => {
  assert.deepEqual([...lists.phishing.hosts], ['bad.test', 'worse.test', '1.2.3.4', 'port.test', 'root.test']);
  assert.deepEqual([...lists.phishing.pages], [
    ['docs.shared.test', ['/forms/d/abc/viewform', '/x?id=1&b=2']],
    ['pages.shared.test', ['/evil/']],
  ]);
});

test('a host and what is under it, not one that only looks alike', () => {
  for (const url of ['http://bad.test', 'https://login.bad.test/a?b', 'https://BAD.test./', 'https://bad.test:8443/']) assert.equal(dangerOf(url, lists), 'phishing', url);
  assert.equal(dangerOf('https://virus.test/x.dmg', lists), 'malware');
  for (const url of ['https://notbad.test/', 'https://bad.test.example/', 'https://example.org/?u=https://bad.test/', 'ftp://bad.test/', 'chrome://settings', 'nonsense', '']) assert.equal(dangerOf(url, lists), undefined, url);
  assert.deepEqual([...domainsOf('a.b.co')], ['a.b.co', 'b.co']);
});

test('a page of a host everybody uses, and nothing else there', () => {
  assert.equal(dangerOf('https://docs.shared.test/forms/d/abc/viewform?usp=sf_link', lists), 'phishing');
  assert.equal(dangerOf('https://docs.shared.test/forms/d/abc/viewform/more', lists), 'phishing');
  assert.equal(dangerOf('https://docs.shared.test/forms/d/abc/viewformer', lists), undefined);
  assert.equal(dangerOf('https://docs.shared.test/', lists), undefined);
  assert.equal(dangerOf('https://docs.shared.test/x?id=1&b=2&c=3', lists), 'phishing');
  assert.equal(dangerOf('https://docs.shared.test/x?id=1&b=23', lists), undefined);
  assert.equal(dangerOf('https://pages.shared.test/evil/login.html', lists), 'phishing');
  assert.equal(dangerOf('https://a.docs.shared.test/forms/d/abc/viewform', lists), undefined);
});

test('a site opened all the same is left alone, that one only', () => {
  const allowed = new Set(['login.bad.test']);
  assert.equal(dangerOf('https://login.bad.test/', lists, allowed), undefined);
  assert.equal(dangerOf('https://bad.test/', lists, allowed), 'phishing');
  assert.deepEqual(allowRule(allowed)[0].condition.requestDomains, ['login.bad.test']);
  assert.deepEqual(allowRule(new Set()), []);
});

test('the page to try the warning on', () => {
  assert.equal(dangerOf('https://testsafebrowsing.appspot.com/s/phishing.html', {}), 'phishing');
  assert.equal(dangerOf('https://testsafebrowsing.appspot.com/s/malware.html', {}), 'malware');
  assert.equal(dangerOf('https://testsafebrowsing.appspot.com/', {}), undefined);
});

test('a broken download doesn’t take the place of a list', () => {
  const of = (n: number) => parseUnsafeList(Array.from({ length: n }, (_, i) => `h${i}.test`).join('\n'));
  assert.equal(plausible(parseUnsafeList('<!doctype html><title>Not found</title>')), false);
  assert.equal(plausible(of(5000)), true);
  assert.equal(plausible(of(2000), of(9000)), false);
  assert.equal(plausible(of(8000), of(9000)), true);
});

test('the rules hold every host once, in numbers of their own', () => {
  const many = { phishing: parseUnsafeList(Array.from({ length: 4500 }, (_, i) => `h${i}.test`).join('\n')), malware: parseUnsafeList('h1.test\nother.test') };
  const rules = unsafeRules(many);
  assert.deepEqual(rules.map((r) => r.condition.requestDomains!.length), [2000, 2000, 501]);
  assert.ok(rules.every((r) => r.id >= UNSAFE_RULES.first && r.id < UNSAFE_RULES.allow));
  assert.equal(new Set(rules.flatMap((r) => r.condition.requestDomains!)).size, 4501);
});

test('a site opened all the same gets around no rule of the connection, Tailscale or HTTPS Only', () => {
  const [allow] = allowRule(new Set(['bad.test']));
  const others = [...refusals(['100.64.0.0/10'], []), ...privacyRules({ httpsOnly: true } as never)];
  assert.ok(others.length > 1);
  for (const { priority } of others) assert.ok(allow.priority! < priority!);
  // connection.ts gives all of its rules this one.
  assert.ok(allow.priority! < 100);
  assert.ok(unsafeRules(lists).every(({ priority }) => priority! > 3 && priority! < allow.priority!));
  assert.notEqual(allowRule(new Set(['bad.test']), UNSAFE_RULES.allowIncognito)[0].id, allow.id);
});

test('a list is read up to its limit, whatever its server says of its length', async () => {
  assert.equal(await textUpTo(new Response('é.test\nb.test'), 100), 'é.test\nb.test');
  await assert.rejects(textUpTo(new Response('x'.repeat(101)), 100), /too long/);
});
