/** How fast downloads go and how long they still take. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DownloadSpeeds } from '../lib/downloadSpeed.ts';
import { timeLeft } from '../lib/timeLeft.ts';

test('nothing is said in the first second', () => {
  const speeds = new DownloadSpeeds();
  assert.deepEqual([0, 500, 1000].map((at) => speeds.of('a', at * 2, at)), [undefined, undefined, 2000]);
});

test('it follows the last seconds, not the whole download', () => {
  const speeds = new DownloadSpeeds();
  for (let at = 0; at <= 10_000; at += 500) speeds.of('a', at, at);
  let speed: number | undefined;
  for (let at = 10_500; at <= 16_000; at += 500) speed = speeds.of('a', 10_000 + (at - 10_000) * 5, at);
  assert.equal(speed, 5000);
  for (let at = 16_500; at <= 22_000; at += 500) speed = speeds.of('a', 40_000, at);
  assert.equal(speed, 0, 'stalled');
});

test('one that begins again, or was paused, has no speed of before', () => {
  const speeds = new DownloadSpeeds();
  for (let at = 0; at <= 2000; at += 500) speeds.of('a', at, at);
  assert.equal(speeds.of('a', 0, 2500), undefined);
  for (let at = 3000; at <= 5000; at += 500) speeds.of('a', at, at);
  speeds.keep(new Set());
  assert.equal(speeds.of('a', 9000, 60_000), undefined);
});

test('time left, in the unit that reads best', () => {
  const said = (s?: number) => { const left = timeLeft(s); return left && left.text.replace('{n}', String(left.n)); };
  assert.deepEqual([3.2, 59, 60, 200, 5400, 86_400, 3 * 86_400].map(said), ['4 s left', '59 s left', '1 min left', '3 min left', '2 h left', '24 h left', '3 days left']);
  for (const none of [undefined, 0, -1, NaN, Infinity, 30 * 86_400]) assert.equal(said(none), undefined);
});
