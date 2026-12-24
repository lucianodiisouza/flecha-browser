/** What a download that doesn't end is waiting for. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFull, waitingFor } from '../lib/downloadWaiting.ts';

const NOW = Date.parse('2026-12-24T12:00:00Z');
/** As chrome.downloads describes a file from an http page that Chromium holds back. */
const item = (over: object = {}) =>
  ({
    state: 'in_progress',
    danger: 'safe',
    filename: '/Users/me/Downloads/a.bin',
    startTime: '2026-12-24T11:59:00Z',
    url: 'http://files.example/a.bin',
    finalUrl: 'http://files.example/a.bin',
    referrer: 'http://files.example/',
    bytesReceived: 3000,
    totalBytes: 3000,
    ...over,
  }) as chrome.downloads.DownloadItem;
const https = { url: 'https://files.example/a.bin', finalUrl: 'https://files.example/a.bin', referrer: 'https://files.example/' };

test('a file from http that has everything and doesn\'t end is held back as insecure', () => {
  assert.equal(waitingFor(item(), NOW, 1000), 'insecure');
  assert.equal(waitingFor(item(), NOW, 200), undefined, 'one that is just ending');
});

test('any http step counts: the address asked for, the one it came from, the page', () => {
  for (const step of ['url', 'finalUrl', 'referrer']) assert.equal(waitingFor(item({ ...https, [step]: 'http://files.example/' }), NOW, 1000), 'insecure', step);
  const blob = { url: 'blob:http://files.example/1b2c', finalUrl: 'blob:http://files.example/1b2c', referrer: '' };
  assert.equal(waitingFor(item(blob), NOW, 1000), 'insecure', 'a file the page made');
});

test('this computer isn\'t insecure, as for Chromium', () => {
  for (const host of ['localhost:3000', 'app.localhost', '127.0.0.1:8080', '[::1]:8080']) {
    const address = `http://${host}/a.bin`;
    assert.equal(waitingFor(item({ url: address, finalUrl: address, referrer: address }), NOW, 1000), undefined, host);
  }
  const lookalike = 'http://localhost.example/a.bin';
  assert.equal(waitingFor(item({ ...https, url: lookalike }), NOW, 1000), 'insecure');
});

test('held back with no http in sight: said without a reason, and not at once', () => {
  assert.equal(waitingFor(item(https), NOW, 1000), undefined);
  assert.equal(waitingFor(item(https), NOW, 5000), 'held');
  assert.equal(waitingFor(item({ ...https, referrer: '' }), NOW, 5000), 'held');
});

test('without a name, the Save dialog is waiting for an answer', () => {
  assert.equal(waitingFor(item({ ...https, filename: '' }), NOW, 0), 'place');
  assert.equal(waitingFor(item({ filename: '' }), NOW, 60_000), 'place', 'asked before anything is said about http');
  assert.equal(waitingFor(item({ ...https, filename: '', startTime: '2026-12-24T11:59:59.500Z' }), NOW, 0), undefined, 'just begun');
});

test('a dangerous kind of file waits for a yes, one you said yes to doesn\'t', () => {
  assert.equal(waitingFor(item({ ...https, danger: 'file' }), NOW, 0), 'dangerous');
  assert.equal(waitingFor(item({ ...https, danger: 'accepted' }), NOW, 1000), undefined);
});

test('nothing to wait for once it is over', () => {
  for (const state of ['complete', 'interrupted']) assert.equal(waitingFor(item({ state, danger: 'file' }), NOW, 60_000), undefined);
});

test('full means every byte of a size that is known', () => {
  assert.equal(isFull(item()), true);
  assert.equal(isFull(item({ bytesReceived: 2999 })), false);
  assert.equal(isFull(item({ bytesReceived: 0, totalBytes: 0 })), false);
  assert.equal(isFull(item({ state: 'complete' })), false);
});
