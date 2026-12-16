/** install_extension finds the extension id in what it's given. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionId } from '../../shared/webstore.ts';

test('an extension id is read from an id or a Web Store URL', () => {
  const id = 'aejbmaihhlajphnlcdbojkjbdckkfdki';
  assert.equal(extensionId(id), id);
  assert.equal(extensionId(` ${id} `), id);
  assert.equal(extensionId(`https://chromewebstore.google.com/detail/video-speed-controller/${id}`), id);
  assert.equal(extensionId(`https://chromewebstore.google.com/detail/${id}?hl=fr`), id);
  assert.equal(extensionId('https://chromewebstore.google.com/'), undefined);
  assert.equal(extensionId('not-an-id'), undefined);
  assert.equal(extensionId('aejbmaihhlajphnlcdbojkjbdckkfdkz'), undefined);
});
