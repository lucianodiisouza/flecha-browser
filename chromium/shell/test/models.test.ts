/** Claude beside the local models: what is sent where, and how much of a page. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLAUDE_MODELS, MAX_TEXT, fitPage, isClaude, isRemote, maxText, modelName, startMessages, whereItRuns, type AiMessage } from '../lib/localAi.ts';

test('only Claude’s own ids are Claude, and the window says the text leaves the computer', () => {
  for (const { id } of CLAUDE_MODELS) {
    assert.ok(isClaude(id) && isRemote(id));
    assert.match(modelName(id), /^Claude /);
    assert.match(whereItRuns(id), /sent to Anthropic/);
    assert.ok(maxText(id) > MAX_TEXT);
  }
  // A local model may be called anything.
  for (const name of [undefined, '', 'llama3.1:8b', 'claude-like:7b']) {
    assert.ok(!isClaude(name));
    assert.match(whereItRuns(name), /on this computer/);
    assert.equal(maxText(name), MAX_TEXT);
  }
});

test('a page read for Claude is cut for a local model, and its question kept', () => {
  const long = startMessages('ask', { title: 'T', url: 'https://a.ch', text: 'mot '.repeat(12_000) }, 'fr', 'Quelle date ?');
  const chat: AiMessage[] = [...long, { role: 'assistant', content: 'r' }, { role: 'user', content: 'Et après ?' }];
  const cut = fitPage(chat, MAX_TEXT);
  assert.ok(cut[1].content.length < MAX_TEXT + 1200);
  assert.ok(cut[1].content.startsWith('<page>\nTitle: T') && cut[1].content.endsWith('</page>\n\nQuelle date ?'));
  assert.deepEqual([cut[0], ...cut.slice(2)], [chat[0], ...chat.slice(2)]);
  const short = startMessages('summarize', { title: 'T', url: 'https://a.ch', text: 'court' }, 'fr');
  assert.deepEqual(fitPage(short, MAX_TEXT), short);
});
