import assert from 'node:assert/strict';
import { test } from 'node:test';
import { siteBoostName, visibleCode } from '../lib/boostFiles.ts';

test('an agent saves a boost for one site', () => {
  assert.equal(siteBoostName('github.com.css'), 'github.com.css');
  assert.equal(siteBoostName('GitHub.com.ts'), 'github.com.ts');
  assert.equal(siteBoostName('localhost.css'), 'localhost.css');
});

test('an agent never saves a boost for every site', () => {
  for (const name of ['all.css', 'ALL.ts', 'com.css', '.com.css', 'github.com', 'github.com.js', 'a b.com.css', '../x.com.css', 'constructor.ts'])
    assert.equal(siteBoostName(name), undefined, name);
});

test('an ending that many sites share is no site', () => {
  for (const host of ['co.uk', 'com.br', 'org.au', 'github.io', 'vercel.app', 'blogspot.com']) assert.equal(siteBoostName(`${host}.css`), undefined, host);
  for (const host of ['bbc.co.uk', 'me.github.io', 't.co', 'x.com', 'web.de']) assert.equal(siteBoostName(`${host}.ts`), `${host}.ts`);
});

test('code to approve hides nothing', () => {
  assert.equal(visibleCode('a {\r\n\tcolor: red;\n}'), 'a {\n\tcolor: red;\n}');
  assert.equal(visibleCode('a\u202eb\u200bc\rd'), 'a‹U+202E›b‹U+200B›c‹U+000D›d');
});
