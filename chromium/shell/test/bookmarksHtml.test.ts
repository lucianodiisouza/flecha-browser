/** What an exported bookmarks file becomes. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBookmarksHtml } from '../../native-host/bookmarksHtml.ts';

const title = (text: string) => parseBookmarksHtml(`<DL><DT><A HREF="https://a.com">${text}</A></DL>`)[0];

test('entities in a title are decoded', () => {
  assert.deepEqual(title('a &amp; b &#233;'), { kind: 'tab', url: 'https://a.com', title: 'a & b é' });
});

test('an unknown entity stays as written, even one named like a method of every object', () => {
  for (const entity of ['&nope;', '&constructor;']) assert.deepEqual(title(entity), { kind: 'tab', url: 'https://a.com', title: entity });
});
