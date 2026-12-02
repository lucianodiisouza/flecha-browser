/** The windows a session opens again. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSavedWindows, reopenOrder, savedOnDesktop } from '../lib/savedWindows.ts';

const view = (activeSpaceId: string) => ({ activeSpaceId, activeTabs: { [activeSpaceId]: 't1' }, recent: { t1: 5 }, sidebarVisible: true });

test('saved windows come back as they were stored', () => {
  const stored = [
    { view: view('work'), bounds: { left: 0, top: 30, width: 1500, height: 1600 }, restoration: 'YmxvYg==', desktop: 'space:' },
    { view: { ...view('home'), sidebarVisible: false, inheritsHistory: true } },
  ];
  assert.deepEqual(parseSavedWindows(JSON.parse(JSON.stringify(stored))), stored);
});

test('what is not a window is dropped, and a broken place or restoration with it', () => {
  assert.deepEqual(parseSavedWindows(undefined), []);
  assert.deepEqual(parseSavedWindows('windows'), []);
  const parsed = parseSavedWindows([
    null,
    { view: { activeTabs: {} } },
    { view: view('work'), bounds: { left: 0, top: 0, width: 0, height: 900 }, restoration: 7 },
    { view: { activeSpaceId: 'home', activeTabs: {} } },
  ]);
  assert.deepEqual(parsed, [{ view: view('work') }, { view: { activeSpaceId: 'home', activeTabs: {}, recent: {}, sidebarVisible: true } }]);
});

test('the window last in front opens last, and alone takes the focus', () => {
  const [front, second, third] = parseSavedWindows([{ view: view('a') }, { view: view('b') }, { view: view('c') }]);
  assert.deepEqual(reopenOrder([front, second, third], front), [
    { window: second, focused: false },
    { window: third, focused: false },
    { window: front, focused: true },
  ]);
  assert.deepEqual(reopenOrder([], undefined), []);
});

test('with the front window open already, the rest open behind it', () => {
  const [front, second, third] = parseSavedWindows([{ view: view('a') }, { view: view('b') }, { view: view('c') }]);
  assert.deepEqual(reopenOrder([second, third], front), [
    { window: second, focused: false },
    { window: third, focused: false },
  ]);
});

test('an open window takes the place of the saved one on its desktop', () => {
  const saved = parseSavedWindows([
    { view: view('a'), desktop: 'space:3' },
    { view: view('b'), desktop: 'space:' },
    { view: view('c'), desktop: 'space:' },
    { view: view('d') },
  ]);
  assert.equal(savedOnDesktop(saved, 'space:'), saved[1]);
  assert.equal(savedOnDesktop(saved, 'space:3'), saved[0]);
  assert.equal(savedOnDesktop(saved, 'space:7'), undefined);
  // Where the browser can't say the desktop, nothing is taken for it.
  assert.equal(savedOnDesktop(saved, ''), undefined);
  assert.equal(savedOnDesktop(saved, undefined), undefined);
});
