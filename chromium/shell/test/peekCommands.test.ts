/** Shortcuts while a Peek is open. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { peekShortcut } from '../lib/peekCommands.ts';
import { SHORTCUTS } from '../lib/shortcuts.ts';

test('reload, history, zoom and Developer Tools are the Peek\'s', () => {
  for (const id of ['reload', 'hardReload', 'back', 'forward', 'zoomIn', 'zoomOut', 'actualSize', 'devTools']) {
    assert.deepEqual(peekShortcut(id), { kind: 'page', command: id });
  }
});

test('copying the link copies the Peek\'s', () => {
  assert.deepEqual(peekShortcut('copyLink'), { kind: 'link', command: 'copyLink' });
  assert.deepEqual(peekShortcut('copyMarkdown'), { kind: 'link', command: 'copyMarkdown' });
});

test('Close tab closes the Peek', () => {
  assert.deepEqual(peekShortcut('closeTab'), { kind: 'close' });
});

test('shortcuts about a tab leave the tab behind the Peek alone', () => {
  for (const id of ['pinTab', 'duplicateTab', 'muteTab', 'find', 'screenshot', 'viewSource']) assert.deepEqual(peekShortcut(id), { kind: 'none' });
});

test('the window\'s shortcuts run as always', () => {
  for (const id of ['newTab', 'toggleSidebar', 'nextTab', 'nextSpace', 'settings', 'reopenTab', 'selectTab:1', 'summarizePage']) assert.equal(peekShortcut(id), undefined);
});

test('every shortcut it knows is a real one', () => {
  const ids: string[] = SHORTCUTS.map((s) => s.id);
  const known = ['reload', 'hardReload', 'back', 'forward', 'zoomIn', 'zoomOut', 'actualSize', 'devTools', 'copyLink', 'copyMarkdown', 'find', 'pinTab', 'duplicateTab', 'muteTab', 'screenshot', 'viewSource', 'responsive', 'nextEnvironment', 'editBoost'];
  for (const id of known) assert.ok(ids.includes(id), id);
});
