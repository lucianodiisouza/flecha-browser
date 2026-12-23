/** When the sidebar says that graphics acceleration went off. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { graphicsAfter } from '../lib/graphics.ts';

const WORKS = { opened: true, refusal: '' };
// Chromium 158's own messages.
const OFF = {
  opened: false,
  refusal:
    'Could not create a WebGL context, VENDOR = 0xffff, DEVICE = 0xffff, GL_VENDOR = Disabled, GL_RENDERER = Disabled, Sandboxed = yes, Optimus = no, AMD switchable = no, Reset notification strategy = 0x0000, ErrorMessage = BindToCurrentSequence failed: .',
};
const BLOCKED = { opened: false, refusal: 'Web page caused context loss and was blocked' };

test('graphics that worked and went off are said once', () => {
  const first = graphicsAfter(undefined, WORKS);
  assert.deepEqual(first, { known: 'worked', say: false });
  const off = graphicsAfter(first.known, OFF);
  assert.deepEqual(off, { known: 'said', say: true });
  assert.deepEqual(graphicsAfter(off.known, OFF), { known: 'said', say: false });
});

test('off from the start stays quiet: starting again would change nothing', () => {
  assert.deepEqual(graphicsAfter(undefined, OFF), { known: undefined, say: false });
});

test('the short block after a crash is not graphics being off', () => {
  assert.deepEqual(graphicsAfter('worked', BLOCKED), { known: 'worked', say: false });
  assert.deepEqual(graphicsAfter('worked', { opened: false, refusal: '' }), { known: 'worked', say: false });
});
