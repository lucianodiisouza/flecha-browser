/** The unread count on a Gmail favorite, from the tab's address and title. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gmailUnread } from '../lib/unread.ts';

const GMAIL = 'https://mail.google.com/mail/u/0/';

test('the inbox title gives the count, in any language', () => {
  assert.equal(gmailUnread(`${GMAIL}#inbox`, 'Inbox (3) - me@example.com - Gmail'), 3);
  assert.equal(gmailUnread(`${GMAIL}#inbox`, 'Caixa de entrada (125) - me@example.com - Gmail'), 125);
  assert.equal(gmailUnread(GMAIL, 'Inbox (1,234) - me@example.com - Example Mail'), 1234);
  assert.equal(gmailUnread(`${GMAIL}#inbox/p2`, 'Boîte de réception (1\u202f234) - me@example.com - Gmail'), 1234);
  assert.equal(gmailUnread(`${GMAIL}#inbox?compose=new`, 'Inbox (3) - me@example.com - Gmail'), 3);
});

test('an inbox with nothing unread is zero', () => {
  assert.equal(gmailUnread(`${GMAIL}#inbox`, 'Inbox - me@example.com - Gmail'), 0);
});

test('a title that does not tell leaves the count as it was', () => {
  assert.equal(gmailUnread(`${GMAIL}#inbox`, 'Gmail'), undefined);
  assert.equal(gmailUnread(`${GMAIL}#inbox/FMfcgzQabc`, 'Invoice (7) - me@example.com - Gmail'), undefined);
  assert.equal(gmailUnread(`${GMAIL}#spam`, 'Spam (9) - me@example.com - Gmail'), undefined);
  assert.equal(gmailUnread('https://example.com/', 'Inbox (3) - me@example.com - Gmail'), undefined);
  assert.equal(gmailUnread('not a url', 'Inbox (3) - me@example.com - Gmail'), undefined);
});
