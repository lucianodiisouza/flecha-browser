/** When the sidebar says that graphics acceleration went off, or came back. Run with `npm test`. */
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
  assert.deepEqual(first, { known: 'worked' });
  const off = graphicsAfter(first.known, OFF);
  assert.deepEqual(off, { known: 'said', say: 'off' });
  assert.deepEqual(graphicsAfter(off.known, OFF), { known: 'said' });
});

test('off from the start stays quiet: starting again would change nothing', () => {
  assert.deepEqual(graphicsAfter(undefined, OFF), { known: undefined });
});

test('after a restart it says whether graphics are back, once either way', () => {
  assert.deepEqual(graphicsAfter('restarted', WORKS), { known: 'worked', say: 'back' });
  const still = graphicsAfter('restarted', OFF);
  assert.deepEqual(still, { known: 'said', say: 'still off' });
  assert.deepEqual(graphicsAfter(still.known, OFF), { known: 'said' });
  // Not sure yet: the next attempt tells.
  assert.deepEqual(graphicsAfter('restarted', BLOCKED), { known: 'restarted' });
});

test('the short block after a crash is not graphics being off', () => {
  assert.deepEqual(graphicsAfter('worked', BLOCKED), { known: 'worked' });
  assert.deepEqual(graphicsAfter('worked', { opened: false, refusal: '' }), { known: 'worked' });
});
