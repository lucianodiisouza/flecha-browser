/** Tabs that go with a closing window. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClosedWindows } from '../lib/closedWindows.ts';

/** As background.ts onRemoved does it: the first tab of a closing main window forgets the window. */
function closeWindow(closed: ClosedWindows, open: Set<number>, windowId: number, tabs: number) {
  const kept: boolean[] = [];
  for (let i = 0; i < tabs; i++) {
    const info = { windowId, isWindowClosing: true };
    const withWindow = closed.wentWithWindow(info, open.has(windowId));
    if (withWindow && open.delete(windowId)) closed.add(windowId, true);
    kept.push(withWindow);
  }
  return kept;
}

test('every tab of a closing main window goes with it, not just the first', () => {
  const closed = new ClosedWindows();
  const open = new Set([1]);
  assert.deepEqual(closeWindow(closed, open, 1, 5), [true, true, true, true, true]);
  assert.equal(closed.has(1), true);
});

test('a tab closed on its own does not go with its window', () => {
  const closed = new ClosedWindows();
  assert.equal(closed.wentWithWindow({ windowId: 1, isWindowClosing: false }, true), false);
});

test('a popup is not a main window: its tabs close with it', () => {
  const closed = new ClosedWindows();
  assert.deepEqual(closeWindow(closed, new Set(), 7, 2), [false, false]);
});

test('a window that closed before it was known is closed, and none of its tabs is a main window\'s', () => {
  const closed = new ClosedWindows();
  closed.add(3, false);
  assert.equal(closed.has(3), true);
  assert.equal(closed.wentWithWindow({ windowId: 3, isWindowClosing: true }, false), false);
});
