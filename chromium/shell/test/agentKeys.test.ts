import assert from 'node:assert/strict';
import test from 'node:test';
import { agentKey } from '../lib/agentKeys.ts';

test('punctuation types itself and is never an editing key', () => {
  for (const key of ".-'(&%#$!/é") assert.deepEqual(agentKey(key), { code: '', keyCode: 0, text: key });
});

test('letters, digits, named and function keys have their own codes', () => {
  assert.deepEqual(agentKey('a'), { code: 'KeyA', keyCode: 65, text: 'a' });
  assert.deepEqual(agentKey('7'), { code: 'Digit7', keyCode: 55, text: '7' });
  assert.deepEqual(agentKey('F5'), { code: 'F5', keyCode: 116 });
  assert.equal(agentKey('Delete').keyCode, 46);
  assert.equal(agentKey('Enter').text, '\r');
});

test('a key that can’t be pressed is an error', () => {
  for (const key of ['Control+A', 'Entr', '', 'toString']) assert.throws(() => agentKey(key), /Can’t press/);
});
