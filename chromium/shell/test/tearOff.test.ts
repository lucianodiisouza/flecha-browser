/** Where the window for a tab dragged out of its window opens. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dropPlace } from '../lib/tearOff.ts';

const screens = [
  { left: 0, top: 0, width: 1920, height: 1040 },
  { left: -1920, top: 0, width: 1920, height: 1080 },
];
const size = { width: 1200, height: 800 };

test('a dropped tab’s window opens under the pointer', () => {
  assert.deepEqual(dropPlace(300, 120, size, screens), { left: 220, top: 100 });
});

test('it stays whole on the screen the tab was dropped on', () => {
  assert.deepEqual(dropPlace(-10, 1000, size, screens), { left: -1200, top: 280 });
  assert.deepEqual(dropPlace(5, 5, size, screens), { left: 0, top: 0 });
  // Larger than the screen: its top left corner shows.
  assert.deepEqual(dropPlace(900, 500, { width: 3000, height: 2000 }, screens), { left: 0, top: 0 });
});

test('off every screen there is no place', () => {
  assert.equal(dropPlace(5000, 10, size, screens), undefined);
});
