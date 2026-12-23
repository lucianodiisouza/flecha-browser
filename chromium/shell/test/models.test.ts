/** What a feature knows about its model, and how much of a page it gets. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TEXT, fitPage, startMessages, type AiMessage } from '../lib/localAi.ts';

test('a page read for a bigger model is cut for a smaller one, and its question kept', () => {
  const long = startMessages('ask', { title: 'T', url: 'https://a.ch', text: 'mot '.repeat(12_000) }, 'fr', 'Quelle date ?');
  const chat: AiMessage[] = [...long, { role: 'assistant', content: 'r' }, { role: 'user', content: 'Et après ?' }];
  const cut = fitPage(chat, MAX_TEXT);
  assert.ok(cut[1].content.length < MAX_TEXT + 1200);
  assert.ok(cut[1].content.startsWith('<page>\nTitle: T') && cut[1].content.endsWith('</page>\n\nQuelle date ?'));
  assert.deepEqual([cut[0], ...cut.slice(2)], [chat[0], ...chat.slice(2)]);
  const short = startMessages('summarize', { title: 'T', url: 'https://a.ch', text: 'court' }, 'fr');
  assert.deepEqual(fitPage(short, MAX_TEXT), short);
});
