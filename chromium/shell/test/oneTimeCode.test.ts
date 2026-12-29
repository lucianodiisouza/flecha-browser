/** The code in what was copied, and nothing when it is something else. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIn } from '../lib/oneTimeCode.ts';

test('a code copied on its own', () => {
  assert.equal(codeIn('123456'), '123456');
  assert.equal(codeIn('  0042\n'), '0042');
  assert.equal(codeIn('123 456'), '123456');
  assert.equal(codeIn('123-456'), '123456');
  assert.equal(codeIn('1234 5678'), '12345678');
  assert.equal(codeIn('G-123456'), '123456');
});

test('a code in its message', () => {
  assert.equal(codeIn('Your verification code is 123456. It expires in 10 minutes.'), '123456');
  assert.equal(codeIn('123456 is your Example code'), '123456');
  assert.equal(codeIn('Votre code : 123 456, valable 10 minutes'), '123456');
  assert.equal(codeIn('Ihr Sicherheitscode lautet 4821'), '4821');
  assert.equal(codeIn('Il tuo codice 123456 10 minuti'), '123456');
  assert.equal(codeIn('Order 998877 of 2026-12-23: enter PIN 4821 to confirm'), '4821');
  assert.equal(codeIn('Your code is 123456\n\n@example.com #123456'), '123456');
});

test('anything else you may have copied', () => {
  for (const text of [
    '',
    'hunter2024',
    'barcode1234',
    'xK4-9921-code',
    'https://example.com/orders/123456',
    '+41 79 123 45 67',
    '0791234567',
    '4242 4242 4242 4242',
    'The meeting is on 12.2026 at 14:30',
    'Total: 1234.50',
    'Pay $1234 with this code',
    'Room 4821',
    'code',
  ])
    assert.equal(codeIn(text), undefined, text);
  assert.equal(codeIn(`This code is old. ${'word '.repeat(40)} 4821`), undefined);
  assert.equal(codeIn(`Code 4821 ${'word '.repeat(300)}`), undefined);
});
