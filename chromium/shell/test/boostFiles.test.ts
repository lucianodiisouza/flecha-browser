import assert from 'node:assert/strict';
import { test } from 'node:test';
import { siteBoostName } from '../lib/boostFiles.ts';

test('an agent saves a boost for one site', () => {
  assert.equal(siteBoostName('github.com.css'), 'github.com.css');
  assert.equal(siteBoostName('GitHub.com.ts'), 'github.com.ts');
  assert.equal(siteBoostName('localhost.css'), 'localhost.css');
});

test('an agent never saves a boost for every site', () => {
  for (const name of ['all.css', 'ALL.ts', 'com.css', '.com.css', 'github.com', 'github.com.js', 'a b.com.css', '../x.com.css', 'constructor.ts'])
    assert.equal(siteBoostName(name), undefined, name);
});
