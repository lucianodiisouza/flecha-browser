/** Which pages in a Peek Chromium may ask about. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mayBeWarned } from '../lib/plainHttp.ts';

test('plain http sites may be asked about', () => {
  for (const url of ['http://info.cern.ch/', 'http://192.168.1.1/', 'http://localhost.example/', 'http://site.example:8080/a?b#c']) assert.equal(mayBeWarned(url), true, url);
});

test('https, this computer and the browser\'s own pages never are', () => {
  for (const url of ['https://info.cern.ch/', 'http://localhost:3000/', 'http://app.localhost/', 'http://127.0.0.1:8080/', 'http://[::1]/', 'about:blank', 'chrome://newtab/', '', 'nonsense']) {
    assert.equal(mayBeWarned(url), false, url);
  }
});
