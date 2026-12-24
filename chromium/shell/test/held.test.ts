/** The page that waits for the connection, onion versions, and typed onion addresses. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { resolveInput, webAddress } from '../lib/url.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const outfile = path.join(dir, 'held.cjs');
await build({ entryPoints: [fileURLToPath(new URL('../lib/held.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs', outfile });
const { heldAddress, heldPage, onionOffer } = (await import(pathToFileURL(outfile).href)).default;

const ONION = `${'a'.repeat(56)}.onion`;

test('a held page gives its address back, and only a web one', () => {
  for (const address of [`http://${ONION}/a?b=1#c`, 'https://example.com/?q=100%25&x=#held.html#', 'https://é.example/']) assert.equal(heldAddress(heldPage(address)), address);
  // Why it is held doesn't change the address.
  for (const why of ['failed', 'https', 'onion', 'plain']) assert.equal(heldAddress(heldPage('http://example.com/?a=1#b', why)), 'http://example.com/?a=1#b');
  assert.equal(heldAddress('/held.html?other#https%3A%2F%2Fa.com'), undefined);
  assert.equal(heldAddress('https://example.com/held.html#https%3A%2F%2Fa.com'), undefined);
  for (const bad of ['javascript:alert(1)', 'chrome://settings', 'data:text/html,x', '']) assert.equal(heldAddress(heldPage(bad)), undefined, bad);
  assert.equal(heldAddress('/held.html#%'), undefined);
  assert.equal(heldAddress(undefined), undefined);
});

test('an onion version counts from an https page, and only when it is an onion address', () => {
  assert.equal(onionOffer('https://example.com/a', `http://${ONION}/a`), `http://${ONION}/a`);
  assert.equal(onionOffer('http://example.com/', `http://${ONION}/`), undefined);
  assert.equal(onionOffer(`https://${ONION}/`, `http://${ONION}/`), undefined);
  for (const bad of [undefined, '', 'https://evil.example/', '/a', `javascript:alert('.onion')`, `ftp://${ONION}/`]) assert.equal(onionOffer('https://example.com/', bad), undefined, String(bad));
});

test('a typed onion address opens, and never becomes a search', () => {
  for (const [typed, opens] of [
    [ONION, `http://${ONION}`],
    [`  www.${ONION}/path?q=a b `.trim().replace(' b', 'b'), `http://www.${ONION}/path?q=ab`],
    [`${ONION}:8080/`, `http://${ONION}:8080/`],
    [`https://${ONION}/`, `https://${ONION}/`],
    ['DuckDuckGo.Onion', 'http://DuckDuckGo.Onion'],
  ]) {
    assert.equal(resolveInput(typed), opens);
    assert.equal(webAddress(typed), opens);
  }
  assert.match(resolveInput('what is an onion'), /google/);
});
