/** Page zoom steps. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_ZOOM, MIN_ZOOM, nextZoom } from '../lib/zoom.ts';

test('a step is a tenth, in or out', () => {
  assert.equal(nextZoom(1, 1), 1.1);
  assert.equal(nextZoom(1, -1), 0.9);
});

test('steps add up without drifting', () => {
  let zoom = 1;
  for (let i = 0; i < 10; i++) zoom = nextZoom(zoom, 1);
  assert.equal(zoom, 2);
});

test('zero is actual size', () => {
  assert.equal(nextZoom(2.3, 0), 1);
});

test('zoom stays within its limits', () => {
  assert.equal(nextZoom(MAX_ZOOM, 1), MAX_ZOOM);
  assert.equal(nextZoom(MIN_ZOOM, -1), MIN_ZOOM);
});
