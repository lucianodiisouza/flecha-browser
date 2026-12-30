/**
 * The Watch page's add-on protocol. Run with `npm test`. The cases marked "SDK" are those of
 * Stremio's own client and linter (github.com/Stremio/stremio-addon-client and
 * stremio-addon-linter, MIT), so that Flecha asks an add-on what the others would ask it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addonAddress,
  addonsFor,
  allowedAddonUrl,
  configureUrl,
  homeRows,
  isLocalHost,
  magnetLink,
  parseCatalogAnswer,
  parseManifest,
  parseMetaAnswer,
  parseStreamsAnswer,
  parseSubtitlesAnswer,
  readBounded,
  resourceUrl,
  searchRows,
  supports,
  webUrl,
  type Addon,
} from '../lib/addonProtocol.ts';

const URL_ = 'https://films.example/manifest.json';
const base = { id: 'org.example', version: '1.0.0', name: 'Example', types: ['movie'], catalogs: [] };
const manifest = (more: object) => parseManifest({ ...base, resources: [], ...more }, URL_)!;
const addon = (more: object, enabled = true): Addon => ({ url: `https://${Math.random()}.example/manifest.json`, manifest: manifest(more), enabled, checked: 0 });

test('an address, as typed, pasted or linked', () => {
  assert.equal(addonAddress(' https://films.example/manifest.json '), URL_);
  assert.equal(addonAddress('stremio://films.example/manifest.json'), URL_);
  assert.equal(addonAddress('films.example'), URL_);
  assert.equal(addonAddress('https://films.example/'), URL_);
  assert.equal(addonAddress('https://films.example/configure'), URL_);
  assert.equal(addonAddress('https://films.example/lang=fr/configure/'), 'https://films.example/lang=fr/manifest.json');
  assert.equal(addonAddress('https://films.example/a/manifest.json?key=1#x'), 'https://films.example/a/manifest.json?key=1');
});

test('an address is https, except on this computer (SDK: mapURL)', () => {
  assert.equal(addonAddress('//test.example/'), 'https://test.example/manifest.json');
  assert.equal(addonAddress('http://test.example/'), 'https://test.example/manifest.json');
  assert.equal(addonAddress('http://127.0.0.1:7000/manifest.json'), 'http://127.0.0.1:7000/manifest.json');
  assert.equal(addonAddress('localhost:7000/manifest.json'), 'http://localhost:7000/manifest.json');
  assert.equal(addonAddress('stremio://localhost:7000/manifest.json'), 'http://localhost:7000/manifest.json');
  assert.ok(allowedAddonUrl('http://localhost:7000/x.json') && allowedAddonUrl('https://films.example/x.json'));
  for (const url of ['http://films.example/x.json', 'http://192.168.1.4/x.json', 'file:///x.json', 'nothing']) assert.equal(allowedAddonUrl(url), false, url);
});

test('what is no address', () => {
  for (const input of ['', 'big buck bunny', 'bunny', 'javascript:alert(1)', 'file:///etc/hosts', 'chrome-extension://abc/settings.html', 'ipfs://abc/manifest.json', 'https://me:secret@films.example/']) assert.equal(addonAddress(input), undefined, input);
});

test('the pages of an add-on keep its own settings and escape what is asked', () => {
  assert.equal(resourceUrl(URL_, 'catalog', ['movie', 'top']), 'https://films.example/catalog/movie/top.json');
  assert.equal(resourceUrl(URL_, 'catalog', ['movie', 'top'], { search: 'game of thrones', skip: 100, genre: undefined }), 'https://films.example/catalog/movie/top/search=game%20of%20thrones&skip=100.json');
  assert.equal(resourceUrl('https://films.example/a=1/manifest.json?key=2', 'stream', ['series', 'tt1:1:2']), 'https://films.example/a=1/stream/series/tt1%3A1%3A2.json?key=2');
  assert.equal(resourceUrl(URL_, 'meta', ['movie', '../../x?y#z']), 'https://films.example/meta/movie/..%2F..%2Fx%3Fy%23z.json');
  assert.equal(resourceUrl(URL_, 'catalog', ['movie', 'top'], { genre: 'Action & Adventure' }), 'https://films.example/catalog/movie/top/genre=Action%20%26%20Adventure.json');
  assert.equal(configureUrl('https://films.example/a=1/manifest.json'), 'https://films.example/a=1/configure');
});

test('a manifest needs an id, a name and resources (SDK: linter)', () => {
  for (const value of [undefined, null, 'test', [], {}, { id: 'a' }, { id: 'a', name: 'b' }, { id: 'a', name: 'b', resources: 'stream' }]) assert.equal(parseManifest(value, URL_), undefined);
  assert.equal(manifest({ resources: ['stream'], idPrefixes: null }).resources[0].idPrefixes, undefined);
  const odd = manifest({ resources: ['foo', 'meta', { name: 'stream' }, 7, {}], catalogs: [{}, { id: 'top', type: 'movie' }] });
  assert.deepEqual(odd.resources.map((r) => r.name), ['foo', 'meta', 'stream']);
  assert.deepEqual(odd.catalogs.map((c) => c.name), ['top']);
});

test('resources and types (SDK: isSupported)', () => {
  const m = manifest({ resources: ['meta', 'stream'], types: ['movie', 'channel'] });
  assert.ok(supports(m, 'meta', 'movie', '1') && supports(m, 'stream', 'movie', '1') && supports(m, 'meta', 'channel', '1'));
  assert.ok(!supports(m, 'meta', 'series', '1') && !supports(m, 'madeup', 'series', '1'));
});

test('id prefixes (SDK: isSupported)', () => {
  const m = manifest({ resources: ['meta'], idPrefixes: ['tt', 'yt_id:'] });
  assert.ok(!supports(m, 'meta', 'movie', '1') && supports(m, 'meta', 'movie', 'tt1') && supports(m, 'meta', 'movie', 'yt_id:1'));
});

test('a resource with types and prefixes of its own (SDK: isSupported)', () => {
  const m = manifest({ idPrefixes: ['never'], resources: [{ name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt'] }, { name: 'meta', types: ['other'], idPrefixes: ['local:'] }, { name: 'subtitles', types: ['movie'] }] });
  assert.ok(supports(m, 'stream', 'movie', 'tt2') && !supports(m, 'stream', 'other', 'local:2'));
  assert.ok(supports(m, 'meta', 'other', 'local:2') && !supports(m, 'meta', 'other', 'tt2') && !supports(m, 'meta', 'movie', 'tt2'));
  // Without prefixes of its own, it takes every id.
  assert.ok(supports(m, 'subtitles', 'movie', 'anything'));
});

test('catalogs (SDK: isSupported)', () => {
  const m = manifest({ catalogs: [{ id: 'top', type: 'movie' }, { id: 'top2', type: 'channel' }] });
  assert.ok(supports(m, 'catalog', 'movie', 'top') && supports(m, 'catalog', 'channel', 'top2'));
  assert.ok(!supports(m, 'catalog', 'channel', 'top') && !supports(m, 'catalog', 'series', 'top'));
});

test('who is asked: those turned on that answer it, in the order they were added', () => {
  const [a, b, off, other] = [addon({ resources: ['stream'] }), addon({ resources: ['stream'] }), addon({ resources: ['stream'] }, false), addon({ resources: ['meta'] })];
  assert.deepEqual(addonsFor([a, off, b, other], 'stream', 'movie', 'tt1'), [a, b]);
});

test('home shows what can be read without searching, search asks what can be searched', () => {
  const a = addon({
    catalogs: [
      { type: 'movie', id: 'top', name: 'Popular', extra: [{ name: 'genre', options: ['Drama'] }, { name: 'search' }, { name: 'skip' }] },
      { type: 'movie', id: 'year', extra: [{ name: 'genre', isRequired: true, options: ['2026', '2025'] }] },
      { type: 'movie', id: 'find', extra: [{ name: 'search', isRequired: true }] },
      { type: 'series', id: 'calendar', extra: [{ name: 'calendarVideosIds', isRequired: true }] },
      // The older way.
      { type: 'series', id: 'old', extraSupported: ['search', 'genre'], extraRequired: ['genre'], genres: ['News'] },
    ],
  });
  assert.deepEqual(homeRows([a]).map((r) => [r.catalog.id, r.extra]), [['top', {}], ['year', { genre: '2026' }], ['old', { genre: 'News' }]]);
  assert.deepEqual(searchRows([a], 'bunny').map((r) => [r.catalog.id, r.extra]), [['top', { search: 'bunny' }], ['find', { search: 'bunny' }], ['old', { genre: 'News', search: 'bunny' }]]);
  assert.deepEqual(homeRows([{ ...a, enabled: false }]), []);
});

test('a catalog keeps the titles it can show, each once', () => {
  const metas = [{ id: 'tt1', type: 'movie', name: 'One', poster: 'https://img.example/1.jpg', releaseInfo: 2008 }, { id: 'tt1', type: 'movie', name: 'Again' }, null, 7, { id: 'tt2', type: 'movie' }, { id: {}, type: 'movie', name: 'x' }, { id: 'tt3', type: 'tv', name: 'Three', posterShape: 'landscape', poster: 'javascript:alert(1)' }];
  assert.deepEqual(parseCatalogAnswer({ metas }, URL_), [
    { id: 'tt1', type: 'movie', name: 'One', shape: 'poster', poster: 'https://img.example/1.jpg', year: '2008' },
    { id: 'tt3', type: 'tv', name: 'Three', shape: 'landscape' },
  ]);
  for (const answer of [undefined, [], 'no', { metas: {} }]) assert.deepEqual(parseCatalogAnswer(answer, URL_), []);
  assert.equal(parseCatalogAnswer({ metas: Array.from({ length: 5000 }, (_, i) => ({ id: `${i}`, type: 'movie', name: 'x' })) }, URL_).length, 500);
});

test('text stays text, short and on one side', () => {
  const [title] = parseCatalogAnswer({ metas: [{ id: '1', type: 'movie', name: `<img src=x onerror=alert(1)>\u202e\u0000${'y'.repeat(9999)}` }] }, URL_);
  assert.ok(title.name.startsWith('<img src=x onerror=alert(1)>') && title.name.length <= 300 && !/[\u0000\u202e]/.test(title.name));
});

test('addresses from an add-on are web ones', () => {
  assert.equal(webUrl('https://a.example/x y.mp4'), 'https://a.example/x%20y.mp4');
  assert.equal(webUrl('http://a.example/x.mp4'), 'http://a.example/x.mp4');
  for (const url of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'chrome-extension://abdiaepfgbbhdjaecjipmaailijaaide/settings.html', 'chrome://settings', 'blob:https://a.example/1', 'rtmp://a.example/x', '/x.mp4', '', 7, {}, `https://a.example/${'x'.repeat(5000)}`]) assert.equal(webUrl(url), undefined, String(url).slice(0, 40));
});

test('an add-on elsewhere can’t have pictures or subtitles read from this network', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '10.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.1.1', 'printer.local', 'router', '[fd00::1]', '[fe80::1]', '0.0.0.0']) assert.ok(isLocalHost(host), host);
  for (const host of ['a.example', '8.8.8.8', '172.32.0.1', '11.0.0.1', '[2001:db8::1]']) assert.ok(!isLocalHost(host), host);
  const metas = [{ id: '1', type: 'movie', name: 'x', poster: 'http://192.168.1.1/reboot' }];
  assert.equal(parseCatalogAnswer({ metas }, URL_)[0].poster, undefined);
  assert.equal(parseCatalogAnswer({ metas }, 'http://localhost:7000/manifest.json')[0].poster, 'http://192.168.1.1/reboot');
  assert.deepEqual(parseSubtitlesAnswer({ subtitles: [{ id: 'a', lang: 'eng', url: 'http://127.0.0.1:11470/x' }] }, URL_), []);
});

test('a title’s details, in the newer and older forms', () => {
  const details = parseMetaAnswer(
    {
      meta: {
        id: 'tt1', type: 'series', name: 'Shorts', releaseInfo: '2008-', background: 'https://img.example/b.jpg', imdbRating: 7.4, genre: ['Drama'], director: 'A, B', runtime: '10 min', trailers: [{ source: 'R6MlUcmOul8', type: 'Trailer' }],
        links: [{ name: 'C', category: 'actor', url: 'x' }, { name: 'D', category: 'Cast', url: 'x' }],
        videos: [{ id: 'tt1:1:1', title: 'Pilot', season: 1, episode: 1, released: '2008-04-10T00:00:00.000Z' }, { id: 'tt1:1:2', name: 'Second', season: 1, number: 2, firstAired: 'soon', streams: [{ url: 'https://v.example/2.mp4' }] }, { title: 'no id' }, 3],
      },
    },
    URL_,
  )!;
  assert.deepEqual([details.genres, details.directors, details.cast, details.rating, details.live], [['Drama'], ['A', 'B'], ['C', 'D'], '7.4', false]);
  assert.equal(details.trailer, 'https://www.youtube.com/watch?v=R6MlUcmOul8');
  assert.deepEqual(details.videos.map((v) => [v.title, v.season, v.episode, v.released, v.streams?.length]), [['Pilot', 1, 1, Date.UTC(2008, 3, 10), undefined], ['Second', 1, 2, undefined, 1]]);
  // The protocol's own example wraps it in a list.
  assert.equal(parseMetaAnswer({ meta: [{ id: 'a', type: 'movie', name: 'Bunny' }] }, URL_)?.name, 'Bunny');
  for (const answer of [{}, { meta: null }, { meta: {} }, []]) assert.equal(parseMetaAnswer(answer, URL_), undefined);
});

test('a live channel plays itself, not its programme', () => {
  const videos = [{ id: 'p1', title: 'News', startTime: '2026-09-12T18:00:00.000Z' }];
  assert.deepEqual(parseMetaAnswer({ meta: { id: 'c', type: 'tv', name: 'Channel', videos } }, URL_)!.videos, []);
  assert.equal(parseMetaAnswer({ meta: { id: 'c', type: 'channel', name: 'Channel', videos, behaviorHints: { hasScheduledVideos: true } } }, URL_)!.live, true);
});

test('each kind of stream, and what isn’t one', () => {
  const hash = '209C8226B299B308BEAF2B9CD3FB49212DBD13EC';
  const streams = parseStreamsAnswer(
    {
      streams: [
        { name: '720p', title: 'old way', url: 'https://v.example/a.mp4', behaviorHints: { bingeGroup: 'x-720p', filename: 'a.mp4', videoSize: 12, videoHash: 'abc' }, subtitles: [{ id: 's', url: 'https://v.example/a.srt', lang: 'eng' }, { url: 'file:///x' }] },
        { ytId: 'R6MlUcmOul8' }, { ytId: '../../x?y=' }, { externalUrl: 'https://shop.example/' }, { externalUrl: 'javascript:alert(1)' }, { externalUrl: 'stremio:///detail/series/tt1/tt1%3A1%3A1' },
        { name: 'T', infoHash: hash, sources: ['tracker:udp://t.example:80/announce', 'dht:abc', 'tracker:javascript:alert(1)'] }, { infoHash: 'xyz" onclick="x' }, { rarUrls: [] }, { url: 'rtmp://v.example/x' }, null,
      ],
    },
    URL_,
  );
  assert.deepEqual(streams.map((s) => s.kind), ['url', 'youtube', 'unsupported', 'external', 'unsupported', 'title', 'torrent', 'unsupported', 'unsupported', 'unsupported']);
  assert.deepEqual(streams[0], { kind: 'url', name: '720p', description: 'old way', url: 'https://v.example/a.mp4', group: 'x-720p', filename: 'a.mp4', videoSize: 12, videoHash: 'abc', subtitles: [{ id: 's', url: 'https://v.example/a.srt', lang: 'eng' }] });
  assert.deepEqual([streams[5].kind === 'title' && streams[5].videoId, streams[6].kind === 'torrent' && streams[6].magnet], ['tt1:1:1', `magnet:?xt=urn:btih:${hash.toLowerCase()}&dn=T&tr=udp%3A%2F%2Ft.example%3A80%2Fannounce`]);
  assert.equal(magnetLink('nope', 'x', []), undefined);
});

test('an answer is read up to a limit, and no further', async () => {
  assert.equal(new TextDecoder().decode(await readBounded(new Response('{"metas":[]}'), 100)), '{"metas":[]}');
  let [sent, stopped] = [0, false];
  const endless = new ReadableStream({ pull: (c) => (sent++, c.enqueue(new Uint8Array(1000))), cancel: () => void (stopped = true) });
  await assert.rejects(readBounded(new Response(endless), 10_000), /too big/);
  assert.ok(stopped && sent < 20);
});
