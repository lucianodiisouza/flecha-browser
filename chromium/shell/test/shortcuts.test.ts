import assert from 'node:assert/strict';
import { test } from 'node:test';

/** lib/shortcuts reads the platform once, as it loads, so each platform loads its own copy. */
async function shortcutsOn(userAgent: string): Promise<typeof import('../lib/shortcuts')> {
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent }, configurable: true });
  return import(`../lib/shortcuts.ts?${encodeURIComponent(userAgent)}`);
}
const mac = await shortcutsOn('Macintosh; Intel Mac OS X 10_15_7');
const windows = await shortcutsOn('Windows NT 10.0; Win64; x64');
const linux = await shortcutsOn('X11; Linux x86_64');

test('key names follow the platform', () => {
  assert.equal(mac.displayKeys('Alt+CmdOrCtrl+B'), '⌥⌘B');
  assert.equal(windows.displayKeys('Alt+CmdOrCtrl+B'), 'Ctrl+Alt+B');
  assert.equal(windows.displayKeys('Cmd+`'), 'Win+`');
  assert.equal(linux.displayKeys('Cmd+`'), 'Super+`');
});

test('CmdOrCtrl is the same key as Cmd on macOS and as Ctrl elsewhere', () => {
  assert.equal(mac.sameKeys('CmdOrCtrl+T', 'Cmd+T'), true);
  assert.equal(mac.sameKeys('CmdOrCtrl+T', 'Ctrl+T'), false);
  assert.equal(windows.sameKeys('CmdOrCtrl+T', 'Ctrl+T'), true);
  assert.equal(windows.sameKeys('CmdOrCtrl+T', 'Cmd+T'), false);
});

test('no two commands share their default keys', () => {
  for (const [name, { SHORTCUTS, sameKeys }] of Object.entries({ mac, windows, linux })) {
    const bound = SHORTCUTS.filter((s) => s.keys);
    for (const [i, a] of bound.entries()) {
      for (const b of bound.slice(i + 1)) assert.equal(sameKeys(a.keys, b.keys), false, `${name}: ${a.id} and ${b.id}`);
    }
  }
});

test('off macOS, the new incognito window keeps Ctrl+Shift+N', () => {
  for (const { SHORTCUTS, sameKeys } of [windows, linux]) assert.equal(SHORTCUTS.some((s) => sameKeys(s.keys, 'Ctrl+Shift+N')), false);
});
