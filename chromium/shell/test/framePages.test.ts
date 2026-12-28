/** Finding the windows whose sidebar went away. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { silentFramePages } from '../lib/framePages.ts';

const SHELL = 'chrome-extension://abdiaepfgbbhdjaecjipmaailijaaide';
const frame = (windowId: number, kind = '') => ({ id: `t${windowId}`, url: `${SHELL}/window.html?window=${windowId}${kind}` });
const silent = (targets: Array<{ id: string; url: string }>, windows: number[], connected: number[]) =>
  silentFramePages(targets, SHELL, new Set(windows), new Set(connected)).map((page) => page.windowId);

test('a window whose frame page is connected is left alone', () => {
  assert.deepEqual(silent([frame(1), frame(2)], [1, 2], [1, 2]), []);
});

test('the one that lost its port is found, with the page to reload', () => {
  assert.deepEqual(silentFramePages([frame(1), frame(2)], SHELL, new Set([1, 2]), new Set([1])), [{ targetId: 't2', windowId: 2 }]);
});

test('all of them, when every process went at once', () => {
  assert.deepEqual(silent([frame(1), frame(2)], [1, 2], []), [1, 2]);
});

test('a Flechinha has a frame page too', () => {
  assert.deepEqual(silent([frame(3, '&kind=flechinha')], [3], []), [3]);
});

test('a window that closed, or of another profile, is not this background\'s', () => {
  assert.deepEqual(silent([frame(1), frame(9)], [1], [1]), []);
});

test('other pages are never touched', () => {
  const others = [
    { id: 'a', url: `${SHELL}/background.js` },
    { id: 'b', url: `${SHELL}/settings.html?window=1` },
    { id: 'c', url: 'https://example.org/window.html?window=1' },
    { id: 'd', url: `https://example.org/?next=${SHELL}/window.html?window=1` },
    { id: 'e', url: `${SHELL}/window.html?window=` },
    { id: 'f', url: `${SHELL}/window.html?kind=flechinha` },
  ];
  assert.deepEqual(silent(others, [0, 1], []), []);
});
