/** Regular and incognito downloads with the same number. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isShared, ownDownloads } from '../lib/ownDownloads.ts';

const item = (id: number, url: string, incognito: boolean) => ({ id, url, incognito }) as chrome.downloads.DownloadItem;
const urls = (items: chrome.downloads.DownloadItem[]) => items.map((one) => one.url);

// As an incognito window gets them in Flecha 0.1.6: number 3 is both, and both are marked incognito.
const all = [item(1, 'regular-1', false), item(3, 'regular-3', true), item(4, 'regular-4', false), item(2, 'private-2', true), item(3, 'private-3', true)];

test('an incognito window has its own downloads, not the regular one with the same number', () => {
  assert.deepEqual(urls(ownDownloads(all, true)).sort(), ['private-2', 'private-3']);
});

test('a regular window has the regular ones', () => {
  assert.deepEqual(urls(ownDownloads([item(1, 'regular-1', false), item(3, 'regular-3', false)], false)), ['regular-1', 'regular-3']);
});

test('a number two downloads have is one chrome.downloads can\'t be trusted with', () => {
  assert.equal(isShared(all, 3), true);
  assert.equal(isShared(all, 2), false);
  assert.equal(isShared(all, 9), false);
});
