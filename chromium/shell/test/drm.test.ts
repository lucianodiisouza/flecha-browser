/** Which pages get the "this site needs DRM" note. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRM_HOSTS, drmSite, parseDrmHosts } from '../lib/drm.ts';

test('streaming sites, with or without www', () => {
  assert.equal(drmSite('https://www.netflix.com/browse'), 'netflix.com');
  assert.equal(drmSite('https://netflix.com/'), 'netflix.com');
  assert.equal(drmSite('https://open.spotify.com/track/1'), 'open.spotify.com');
  assert.equal(drmSite('https://globoplay.globo.com/'), 'globoplay.globo.com');
});

test('look-alikes and other pages stay quiet', () => {
  assert.equal(drmSite('https://notnetflix.com/'), undefined);
  assert.equal(drmSite('https://spotify.com/'), undefined);
  assert.equal(drmSite('https://www.youtube.com/watch?v=1'), undefined);
  assert.equal(drmSite('chrome-extension://abc/netflix.com'), undefined);
  assert.equal(drmSite('not a url'), undefined);
});

test('a list of one’s own replaces Flecha’s', () => {
  assert.equal(drmSite('https://www.canalplus.com/', ['canalplus.com']), 'canalplus.com');
  assert.equal(drmSite('https://www.netflix.com/', ['canalplus.com']), undefined);
});

test('the list as typed: addresses, commas, stars and repeats', () => {
  assert.deepEqual(parseDrmHosts('https://www.CanalPlus.com/films?x=1, *.rakuten.tv\n\ncanalplus.com  play.google.com:443'), ['canalplus.com', 'rakuten.tv', 'play.google.com']);
  // Nothing that would take more than the sites meant.
  assert.equal(parseDrmHosts('com * .ch http:// -x-.com a..b'), undefined);
});

test('Flecha’s own list, or none, isn’t kept, so later additions reach it', () => {
  assert.equal(parseDrmHosts(''), undefined);
  assert.equal(parseDrmHosts([...DRM_HOSTS].reverse().join('\n')), undefined);
  assert.equal(parseDrmHosts(DRM_HOSTS.slice(1).join('\n'))?.length, DRM_HOSTS.length - 1);
});
