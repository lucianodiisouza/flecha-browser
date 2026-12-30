/** What the Watch page remembers, and which episode and stream come next. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Details, Stream, Video } from '../lib/addonProtocol.ts';
import { episodeCode, episodesOf, matchStream, nextVideo, parseWatched, recordPosition, resumeTime, seasonsOf, toContinue, type Watching } from '../lib/watching.ts';

const NOW = Date.UTC(2026, 11, 24);
const video = (season: number, episode: number, released = NOW - 1): Video => ({ id: `s:${season}:${episode}`, title: `${season}x${episode}`, season, episode, released });
const videos = [video(0, 1), video(1, 2), video(1, 1), video(2, 1), video(2, 2, NOW + 1000)];
const series: Details = { id: 's', type: 'series', name: 'Series', shape: 'poster', genres: [], directors: [], cast: [], videos, live: false };
const film: Details = { ...series, id: 'f', type: 'movie', name: 'Film', videos: [] };
const at = (title: Details, time: number, more = {}) => ({ title, time, duration: 1000, now: NOW, ...more });

test('seasons in order, the specials last', () => {
  assert.deepEqual(seasonsOf(videos), [1, 2, 0]);
  assert.deepEqual(episodesOf(videos, 1).map((v) => v.episode), [1, 2]);
  assert.deepEqual(seasonsOf([{ id: 'a', title: 'A clip' }]), []);
});

test('the next episode: in its season, then the next season, once it is out', () => {
  assert.equal(nextVideo(videos, 's:1:1', NOW)?.id, 's:1:2');
  assert.equal(nextVideo(videos, 's:1:2', NOW)?.id, 's:2:1');
  assert.equal(nextVideo(videos, 's:2:1', NOW), undefined);
  assert.equal(nextVideo(videos, 's:0:1', NOW), undefined);
  assert.equal(nextVideo(videos, 'gone', NOW), undefined);
  assert.equal(nextVideo([{ id: 'a', title: '' }, { id: 'b', title: '' }], 'a', NOW)?.id, 'b');
  assert.equal(episodeCode(videos[1]), 'S1 E2');
  assert.equal(episodeCode({}), '');
});

test('where a film was left', () => {
  let list = recordPosition([], at(film, 300));
  assert.deepEqual([list[0].time, resumeTime(list[0], 'f'), toContinue(list).length], [300, 300, 1]);
  list = recordPosition(list, at(film, 980));
  assert.equal(list.length, 1);
  assert.deepEqual([toContinue(list), resumeTime(list[0], 'f'), list[0].seen], [[], 0, { f: 1 }]);
});

test('a film opened by mistake, or without an end, isn’t kept', () => {
  assert.deepEqual(recordPosition([], at(film, 2)), []);
  assert.deepEqual(recordPosition([], at(film, 300, { duration: Infinity })), []);
  assert.deepEqual(recordPosition([], at(film, 300, { duration: NaN })), []);
});

test('an episode finished puts the next one in its place', () => {
  const list = recordPosition(recordPosition([], at(series, 500, { video: videos[2] })), at(series, 990, { video: videos[2] }));
  assert.deepEqual([list[0].videoId, list[0].time, list[0].episode?.episode, list[0].seen], ['s:1:2', 0, 2, { 's:1:1': 1 }]);
  assert.equal(toContinue(list).length, 1);
  const last = recordPosition(list, at(series, 990, { video: videos[3] }));
  assert.deepEqual(toContinue(last), []);
});

test('the last one watched is first, and the list has an end', () => {
  let list: Watching[] = [];
  for (let i = 0; i < 250; i++) list = recordPosition(list, at({ ...film, id: `f${i}` }, 300, { now: NOW + i }));
  assert.deepEqual([list.length, list[0].id, toContinue(list)[0].id], [200, 'f249', 'f249']);
  assert.deepEqual(parseWatched(JSON.parse(JSON.stringify(list))), list);
  assert.deepEqual(parseWatched([null, {}, 'x']), []);
  assert.deepEqual(parseWatched('x'), []);
});

test('the same stream again: its file, its group, its name', () => {
  const stream = (name: string, url: string, group?: string): Stream => ({ kind: 'url', name, url, description: '', subtitles: [], group });
  const streams = [{ kind: 'torrent', name: '480p', magnet: 'magnet:', description: '', subtitles: [] } as Stream, stream('1080p', 'https://v/1', 'g-1080'), stream('480p', 'https://v/2', 'g-480')];
  const mark = { addon: 'a', name: '480p', group: 'g-1080', url: 'https://v/2' };
  assert.equal(matchStream(streams, mark)?.url, 'https://v/2');
  assert.equal(matchStream(streams, { ...mark, url: 'https://v/old' })?.url, 'https://v/1');
  assert.equal(matchStream(streams, { addon: 'a', name: '480p' })?.url, 'https://v/2');
  assert.equal(matchStream(streams, { addon: 'a', name: '720p' }), undefined);
});
