/** What the Watch page makes of a stream that doesn't play. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clock, fileType, troubleOf, unreadable } from '../lib/playback.ts';

test('the file type, by the name given or the address', () => {
  assert.equal(fileType('https://v.example/a.MKV?x=1'), 'mkv');
  assert.equal(fileType('https://v.example/play/123', 'Film.2008.avi'), 'avi');
  assert.equal(fileType('https://v.example/play.php', 'Film 720p'), undefined);
  assert.equal(fileType('https://v.example/%E0%A4%A'), undefined);
  assert.ok(unreadable('avi') && unreadable('mpd') && !unreadable('mkv') && !unreadable(undefined));
});

test('why it stopped', () => {
  // As Chromium words them.
  const format = { code: 4, message: 'PipelineStatus::DEMUXER_ERROR_COULD_NOT_OPEN: FFmpegDemuxer: open context failed' };
  assert.equal(troubleOf(format, 'avi', 206), 'format');
  assert.equal(troubleOf({ code: 4, message: 'MEDIA_ELEMENT_ERROR: Format error' }, 'mp4', 404), 'gone');
  assert.equal(troubleOf(format, 'mp4', undefined), 'network');
  assert.equal(troubleOf({ code: 2, message: '' }, 'mp4', 206), 'network');
  assert.equal(troubleOf({ code: 3, message: 'PIPELINE_ERROR_DECODE' }, 'mp4', 206), 'damaged');
});

test('times as a clock', () => {
  assert.deepEqual([0, 65, 3723.9].map(clock), ['0:00', '1:05', '1:02:03']);
});
