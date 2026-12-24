/** Each debrid service, answered with the examples of its own documentation. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundled first, as the shell is: the module's imports have no extensions, which Node won't resolve.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const outfile = path.join(dir, 'debrid.mjs');
await build({ entryPoints: [fileURLToPath(new URL('../lib/debrid.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', outfile });
const { DEBRIDS, DebridError, debridService, debridText, isDebrid, onSite, savedName } = (await import(pathToFileURL(outfile).href)) as typeof import('../lib/debrid');
type Id = keyof typeof DEBRIDS;

const MAGNET = 'magnet:?xt=urn:btih:842783e3005495d5d1637f5364b59343c7844707&dn=ubuntu-18.04.2-live-server-amd64.iso';
const LINK = 'http://example.com/somefile';

type Answer = unknown | ((body: string) => unknown);
/** A service that knows these calls ("GET user") and records what it was asked. */
function service(id: Id, base: string, answers: Record<string, Answer>) {
  const calls: Array<{ call: string; url: string; key: string | null; body: string }> = [];
  const made = debridService(id, 'KEY', async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith(base), url);
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    const body = init.body instanceof FormData ? JSON.stringify([...init.body.entries()]) : String(init.body ?? '');
    const call = `${init.method ?? 'GET'} ${url.slice(base.length)}`;
    calls.push({ call, url, key: new Headers(init.headers).get('Authorization'), body });
    const answer = answers[call];
    if (answer === undefined) return Response.json({ error: 'unknown call ' + call }, { status: 404 });
    const value = typeof answer === 'function' ? answer(body) : answer;
    return value instanceof Response ? value : Response.json(value);
  });
  return { made, calls };
}
const problem = (name: string) => (err: unknown) => err instanceof DebridError && err.problem === name;

test('Real-Debrid', async () => {
  const base = 'https://api.real-debrid.com/rest/1.0/';
  let status = 'waiting_files_selection';
  const { made, calls } = service('real-debrid', base, {
    'GET user': { id: 1, username: 'me', type: 'premium', premium: 86400, expiration: '2027-01-01T00:00:00.000Z' },
    'GET hosts/domains': ['example.com', '1fichier.com'],
    'POST unrestrict/link': (body: string) =>
      body.includes('unsupported') ? Response.json({ error: 'hoster_unsupported', error_code: 16 }, { status: 503 }) : { id: 'X', filename: 'somefile.txt', mimeType: 'text/plain', filesize: 699400192, link: LINK, host: 'example.com', chunks: 16, crc: 1, download: 'https://sgp1.download.real-debrid.com/d/X/somefile.txt', streamable: 0 },
    'POST torrents/addMagnet': Response.json({ id: 'T1', uri: `${base}torrents/info/T1` }, { status: 201 }),
    'GET torrents/info/T1': () => ({ id: 'T1', filename: 'ubuntu.iso', bytes: 1000, progress: status === 'downloaded' ? 100 : 40, speed: 5, status, files: [], links: status === 'downloaded' ? ['https://real-debrid.com/d/A', 'https://real-debrid.com/d/B'] : [] }),
    'POST torrents/selectFiles/T1': new Response(null, { status: 204 }),
  });
  assert.deepEqual(await made.account(), { premium: true });
  assert.equal(await made.takes('https://www.example.com/f/1'), true);
  assert.equal(await made.takes('https://notexample.com/f/1'), false);
  // Its list of sites needs no key, and is asked for once.
  assert.deepEqual(calls.filter((c) => c.call === 'GET hosts/domains').map((c) => c.key), [null]);
  assert.deepEqual(await made.link(LINK), { files: [{ name: 'somefile.txt', size: 699400192, url: 'https://sgp1.download.real-debrid.com/d/X/somefile.txt' }] });
  assert.equal(calls.at(-1)?.key, 'Bearer KEY');
  await assert.rejects(made.link('https://unsupported.example/x'), problem('host'));

  assert.deepEqual(await made.magnet(MAGNET), { job: 'T1' });
  assert.equal(new URLSearchParams(calls.at(-1)?.body).get('magnet'), MAGNET);
  // It waits to be told which files: all of them.
  assert.equal((await made.progress('T1')).state, 'working');
  assert.deepEqual([calls.at(-1)?.call, calls.at(-1)?.body], ['POST torrents/selectFiles/T1', 'files=all']);
  status = 'downloading';
  assert.deepEqual(await made.progress('T1'), { state: 'working', problem: undefined, progress: 0.4, name: 'ubuntu.iso', size: 1000, speed: 5 });
  status = 'dead';
  assert.equal((await made.progress('T1')).problem, 'badTorrent');
  status = 'downloaded';
  assert.equal((await made.progress('T1')).state, 'ready');
  assert.equal((await made.files('T1')).length, 2);
});

test('Real-Debrid: its numeric errors', async () => {
  const cases: Array<[number, number | undefined, string]> = [[401, 8, 'key'], [401, undefined, 'key'], [403, 9, 'premium'], [403, 20, 'premium'], [503, 18, 'limit'], [503, 23, 'limit'], [503, 36, 'limit'], [503, 24, 'gone'], [503, 22, 'address'], [429, 34, 'limit'], [400, 30, 'badTorrent'], [403, 35, 'refused']];
  for (const [status, error_code, name] of cases) {
    const { made } = service('real-debrid', 'https://api.real-debrid.com/rest/1.0/', { 'POST unrestrict/link': Response.json({ error: 'x', error_code }, { status }) });
    await assert.rejects(made.link(LINK), problem(name), `${status} ${error_code}`);
  }
});

test('AllDebrid', async () => {
  let code = 1;
  let delayed = 1;
  const { made, calls } = service('alldebrid', 'https://api.alldebrid.com/', {
    'GET v4/user': { status: 'success', data: { user: { username: 'MyUsername', isPremium: true, premiumUntil: '1545757200' } } },
    'GET v4/hosts/domains': { status: 'success', data: { hosts: ['mega.nz', 'example.com'], streams: ['youtube.com', 'youtu.be'], redirectors: [] } },
    'POST v4/link/unlock': (body: string) => {
      const link = new URLSearchParams(body).get('link')!;
      if (link.includes('slow')) return { status: 'success', data: { filename: 'slow.bin', filesize: 5, delayed: 2457 } };
      if (link.includes('video')) return { status: 'success', data: { link: '', host: 'stream', filename: 'A video', filesize: 0, id: '1nsjw3315ad', streams: [{ id: '140', ext: 'mp3', quality: 'mp3' }, { id: '398+140', quality: 720 }, { id: '137+140', quality: 1080 }] } };
      if (link.includes('direct')) return { status: 'error', error: { code: 'LINK_HOST_NOT_SUPPORTED', message: 'This host or link is not supported' } };
      if (link.includes('down')) return { status: 'error', error: { code: 'LINK_DOWN', message: 'This link is not available on the file hoster website' } };
      return { status: 'success', data: { link: `http://ombfyx.debrid.it/dl/abcdefgh12/${link.split('/').pop()}`, host: 'example', filename: link.split('/').pop(), paws: false, filesize: 699400192, streams: [], id: 'abcdefgh12' } };
    },
    'POST v4/link/streaming': { status: 'success', data: { filename: 'A video.1080.mp4', filesize: 113129149, link: 'https://p1cjev.alldeb.ovh/dl/1nsjw3315ad/video.mp4' } },
    'POST v4/link/delayed': () => ({ status: 'success', data: delayed === 2 ? { status: 2, time_left: 0, link: 'http://ombfyx.debrid.it/dl/abcdefgh12/ubuntu-16.04.1-server-amd64.iso' } : { status: 1, time_left: 45 } }),
    'POST v4/magnet/upload': (body: string) =>
      body.includes('bad') ? { status: 'success', data: { magnets: [{ magnet: 'bad', error: { code: 'MAGNET_INVALID_URI', message: 'Magnet is not valid' } }] } } : { status: 'success', data: { magnets: [{ magnet: MAGNET, hash: '842783e3005495d5d1637f5364b59343c7844707', name: 'ubuntu-18.04.2-live-server-amd64.iso', size: 875773970, ready: true, id: 123456 }] } },
    'POST v4.1/magnet/status': () => ({ status: 'success', data: { magnets: [{ id: 123456, filename: 'ubuntu-16.04.2-live-server-amd64.iso', size: 587400285, status: 'Downloading', statusCode: code, downloaded: 293700142.5, seeders: 7, downloadSpeed: 18874368 }] } }),
    'POST v4/magnet/files': { status: 'success', data: { magnets: [{ id: '123456', files: [{ n: 'folder', e: [{ n: 'deep', e: [{ n: 'a.txt', s: 1, l: 'https://alldebrid.com/f/a.txt' }] }, { n: 'b.txt', s: 2, l: 'https://alldebrid.com/f/b.txt' }] }, { n: 'c.txt', s: 3, l: 'https://alldebrid.com/f/c.txt' }, { n: 'd.txt', s: 4, l: 'http://ombfyx.debrid.it/direct/d.txt' }] }] } },
  });
  assert.deepEqual(await made.account(), { premium: true });
  assert.equal(await made.takes('https://youtu.be/x'), true);
  assert.deepEqual(await made.link('http://example.com/somefile.txt'), { files: [{ name: 'somefile.txt', size: 699400192, url: 'http://ombfyx.debrid.it/dl/abcdefgh12/somefile.txt' }] });
  await assert.rejects(made.link('http://example.com/down'), problem('gone'));
  // The best quality of a video.
  assert.deepEqual(await made.link('http://example.com/video'), { files: [{ name: 'A video.1080.mp4', size: 113129149, url: 'https://p1cjev.alldeb.ovh/dl/1nsjw3315ad/video.mp4' }] });
  assert.equal(new URLSearchParams(calls.at(-1)?.body).get('stream'), '137+140');
  // A link that takes time.
  assert.deepEqual(await made.link('http://example.com/slow'), { job: 'link:2457' });
  assert.equal((await made.progress('link:2457')).state, 'working');
  delayed = 2;
  assert.equal((await made.progress('link:2457')).state, 'ready');
  assert.equal((await made.files('link:2457'))[0].name, 'ubuntu-16.04.1-server-amd64.iso');

  assert.deepEqual(await made.magnet(MAGNET), { job: 'magnet:123456' });
  await assert.rejects(made.magnet('magnet:?bad'), problem('badTorrent'));
  assert.deepEqual(await made.progress('magnet:123456'), { state: 'working', problem: undefined, progress: 0.5, name: 'ubuntu-16.04.2-live-server-amd64.iso', size: 587400285, speed: 18874368 });
  code = 15;
  assert.deepEqual([(await made.progress('magnet:123456')).state, (await made.progress('magnet:123456')).problem], ['error', 'badTorrent']);
  code = 4;
  assert.equal((await made.progress('magnet:123456')).state, 'ready');
  // The last one is a download link already.
  const files = await made.files('magnet:123456');
  assert.deepEqual(files.map((f) => f.name), ['a.txt', 'b.txt', 'c.txt', 'd.txt']);
  assert.equal(files[3].url, 'http://ombfyx.debrid.it/direct/d.txt');
});

test('AllDebrid: its error codes', async () => {
  const cases = { AUTH_BAD_APIKEY: 'key', AUTH_MISSING_APIKEY: 'key', AUTH_USER_BANNED: 'account', AUTH_BLOCKED: 'address', NO_SERVER: 'address', MUST_BE_PREMIUM: 'premium', MAGNET_MUST_BE_PREMIUM: 'premium', FREE_TRIAL_LIMIT_REACHED: 'premium', LINK_HOST_NOT_SUPPORTED: 'host', LINK_HOST_LIMIT_REACHED: 'limit', MAGNET_TOO_MANY_ACTIVE: 'limit', LINK_HOST_UNAVAILABLE: 'hostDown', LINK_PASS_PROTECTED: 'password', MAGNET_TOO_LARGE: 'tooBig' };
  for (const [code, name] of Object.entries(cases)) {
    const { made } = service('alldebrid', 'https://api.alldebrid.com/', { 'POST v4/link/unlock': { status: 'error', error: { code, message: 'x' } } });
    await assert.rejects(made.link(LINK), problem(name), code);
  }
});

test('Premiumize', async () => {
  const transfers = [{ id: 'one', name: 'file.mkv', status: 'running', progress: 0.42, message: 'Downloading from server', folder_id: null as string | null, file_id: null as string | null, created_at: 1700000000 }];
  const { made } = service('premiumize', 'https://www.premiumize.me/api/', {
    'GET account/info': { status: 'success', customer_id: '1234567', premium_until: 4102444800, limit_used: 0.42, booster_points: 0 },
    'GET services/list': { status: 'success', cache: ['exampleservice1'], directdl: ['exampleservice1'], queue: ['exampleservice1', 'exampleservice2'], aliases: {}, regexpatterns: { exampleservice1: ['^https?://(?:www\\.)?exampleservice1\\.com/.*$', '(broken'], exampleservice2: ['^https?://(?:www\\.)?exampleservice2\\.com/.*$'] } },
    'POST transfer/directdl': (body: string) => (body.includes('nope') ? { status: 'error', message: 'Unsupported', code: 'service_unsupported' } : { status: 'success', content: [{ path: 'Folder/video1.mkv', size: 123456789, link: 'https://cdn.example/1' }, { path: 'Folder/video2.mkv', size: 234567890, link: 'https://cdn.example/2' }] }),
    'POST transfer/create': { status: 'success', id: 'one', name: 'file.mkv' },
    'GET transfer/list': () => ({ status: 'success', transfers }),
    'GET item/details?id=F1': { status: 'success', id: 'F1', name: 'file.mkv', size: 5, link: 'https://cdn.example/f1' },
    'GET folder/list?id=D1': { status: 'success', content: [{ id: 'D2', name: 'Sub', type: 'folder' }, { id: 'F2', name: 'a.txt', type: 'file', size: 1, link: 'https://cdn.example/a' }] },
    'GET folder/list?id=D2': { status: 'success', content: [{ id: 'F3', name: 'b.txt', type: 'file', size: 2, link: 'https://cdn.example/b' }] },
  });
  assert.deepEqual(await made.account(), { premium: true });
  assert.equal(await made.takes('https://exampleservice1.com/x'), true);
  // It only fetches these into its own cloud.
  assert.equal(await made.takes('https://exampleservice2.com/x'), false);
  const answer = await made.link('https://exampleservice1.com/x');
  assert.deepEqual('files' in answer && answer.files.map((f) => f.name), ['video1.mkv', 'video2.mkv']);
  await assert.rejects(made.link('https://nope.example/x'), problem('host'));
  assert.deepEqual(await made.magnet(MAGNET), { job: 'one' });
  assert.deepEqual(await made.progress('one'), { state: 'working', problem: undefined, progress: 0.42, name: 'file.mkv' });
  Object.assign(transfers[0], { status: 'finished', progress: 1, file_id: 'F1' });
  assert.equal((await made.progress('one')).state, 'ready');
  assert.deepEqual(await made.files('one'), [{ name: 'file.mkv', size: 5, url: 'https://cdn.example/f1' }]);
  Object.assign(transfers[0], { status: 'seeding', file_id: null, folder_id: 'D1' });
  assert.deepEqual((await made.files('one')).map((f) => f.name), ['b.txt', 'a.txt']);
  assert.equal((await made.progress('gone')).problem, 'gone');
});

test('Debrid-Link', async () => {
  const torrent = { id: '2115ca3cf4356d24510', name: 'The name of torrent', hashString: '29c3aba71472f0df7d07a4b3145007ea5060b92e', status: 4, totalSize: 2556175746, downloadPercent: 50, downloadSpeed: 7, files: [{ id: '1', name: 'The.file.name.ext', size: 1278087873, downloadUrl: 'https://seed20.debrid.link/dl/1', downloadPercent: 50 }] };
  const { made, calls } = service('debrid-link', 'https://debrid-link.com/api/v2/', {
    'GET account/infos': { success: true, value: { username: 'Amy', accountType: 1, premiumLeft: 3628800 } },
    'GET downloader/hosts?keys=name,type,domains': { success: true, value: [{ name: 'uploaded', type: 'host', domains: ['uploaded.net', 'uploaded.to', 'ul.to'] }] },
    'POST downloader/add': (body: string) => (body.includes('limit') ? Response.json({ success: false, error: 'maxLinkHost' }, { status: 400 }) : { success: true, value: { id: 'ab', name: 'Host.link.filename.ext', url: 'http://host.ext/file/...', downloadUrl: 'https://dl6.debrid.link/dl/x', expired: false, chunk: 8, host: 'host', size: 125002 } }),
    'POST seedbox/add': { success: true, value: torrent },
    'GET seedbox/list?ids=2115ca3cf4356d24510': () => ({ success: true, value: [torrent] }),
  });
  assert.deepEqual(await made.account(), { premium: true });
  assert.equal(await made.takes('https://ul.to/abc'), true);
  assert.deepEqual(await made.link(LINK), { files: [{ name: 'Host.link.filename.ext', size: 125002, url: 'https://dl6.debrid.link/dl/x' }] });
  assert.equal(calls.at(-1)?.body, JSON.stringify({ url: LINK }));
  await assert.rejects(made.link('http://example.com/limit'), problem('limit'));
  assert.deepEqual(await made.magnet(MAGNET), { job: torrent.id });
  assert.deepEqual(await made.progress(torrent.id), { state: 'working', progress: 0.5, name: 'The name of torrent', size: 2556175746, speed: 7 });
  torrent.downloadPercent = torrent.files[0].downloadPercent = 100;
  assert.equal((await made.progress(torrent.id)).state, 'ready');
  assert.equal((await made.files(torrent.id))[0].url, 'https://seed20.debrid.link/dl/1');
});

test('TorBox', async () => {
  const item = { id: 12, name: 'a torrent', size: 10, progress: 0.25, download_speed: 3, download_state: 'downloading', download_finished: false, download_present: false, files: null as unknown };
  const { made, calls } = service('torbox', 'https://api.torbox.app/v1/api/', {
    'GET user/me': { success: true, error: null, detail: '', data: { id: 0, plan: 2, premium_expires_at: '2027-01-01T00:00:00Z' } },
    'GET webdl/hosters': { success: true, error: null, detail: '', data: [{ id: 1, name: 'Rapidgator', domains: ['rapidgator.net', 'rg.to'], status: true }] },
    'POST webdl/createwebdownload': { success: true, error: null, detail: 'started', data: { hash: 'x', webdownload_id: 7, auth_id: 'y' } },
    'POST torrents/createtorrent': (body: string) => (body.includes('queued') ? { success: true, detail: 'Torrent queued successfully.', data: { hash: 'x', name: 'y', queued_id: 0 } } : { success: true, error: null, detail: 'Torrent Added Successfully', data: { hash: 'x', torrent_id: 12, auth_id: 'y' } }),
    'GET torrents/myitem?id=12&bypass_cache=true': () => ({ success: true, error: null, detail: '', data: item }),
    'GET webdl/myitem?id=7&bypass_cache=true': Response.json({ success: true, error: 'ITEM_NOT_FOUND', detail: 'No web downloads found for this user.', data: null }, { status: 404 }),
    'GET torrents/requestdl?token=KEY&torrent_id=12&file_id=0': { success: true, error: null, detail: '', data: 'https://store.example/a' },
    'GET torrents/requestdl?token=KEY&torrent_id=12&file_id=1': { success: true, error: null, detail: '', data: 'https://store.example/b' },
  });
  assert.deepEqual(await made.account(), { premium: true });
  assert.equal(await made.takes('https://rg.to/file/1'), true);
  assert.deepEqual(await made.link(LINK), { job: 'webdl:7' });
  await assert.rejects(made.progress('webdl:7'), problem('gone'));
  assert.deepEqual(await made.magnet(MAGNET), { job: 'torrents:12' });
  assert.equal(calls.at(-1)?.body, JSON.stringify([['magnet', MAGNET]]));
  await assert.rejects(made.magnet('magnet:?queued'), problem('limit'));
  assert.deepEqual(await made.progress('torrents:12'), { state: 'working', problem: undefined, progress: 0.25, name: 'a torrent', size: 10, speed: 3 });
  Object.assign(item, { download_finished: true, download_present: true, progress: 1, files: [{ id: 0, name: 'a torrent/a.txt', short_name: 'a.txt', size: 1 }, { id: 1, name: 'a torrent/b.txt', short_name: 'b.txt', size: 2 }] });
  assert.equal((await made.progress('torrents:12')).state, 'ready');
  assert.deepEqual((await made.files('torrents:12')).map((f) => [f.name, f.url]), [['a.txt', 'https://store.example/a'], ['b.txt', 'https://store.example/b']]);
});

test('a wrong key, a service that is down and a redirect are told apart', async () => {
  const wrong: Record<Id, Response> = {
    'real-debrid': Response.json({ error: 'bad_token', error_code: 8 }, { status: 401 }),
    alldebrid: Response.json({ status: 'error', error: { code: 'AUTH_BAD_APIKEY', message: 'The auth apikey is invalid' } }),
    premiumize: Response.json({ status: 'error', message: 'Not logged in.', code: 'authentication_failed' }),
    'debrid-link': Response.json({ success: false, error: 'badToken' }, { status: 401 }),
    torbox: Response.json({ success: false, error: 'BAD_TOKEN', detail: 'Your token is invalid or has expired.', data: null }, { status: 401 }),
  };
  for (const id of Object.keys(DEBRIDS) as Id[]) {
    await assert.rejects(debridService(id, 'KEY', async () => wrong[id]).account(), problem('key'), id);
    await assert.rejects(debridService(id, 'KEY', async () => { throw new TypeError('Failed to fetch'); }).account(), problem('offline'), id);
    await assert.rejects(debridService(id, 'KEY', async () => new Response('<h1>502</h1>', { status: 502 })).account(), problem('offline'), id);
    await assert.rejects(debridService(id, 'KEY', async () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.example' } })).account(), problem('offline'), id);
    assert.match(DEBRIDS[id].keyPage, /^https:\/\//);
    assert.equal(debridText(id, new DebridError('key')).includes('KEY'), false);
  }
});

test('only http and https links are downloaded', async () => {
  for (const download of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', undefined]) {
    const made = debridService('real-debrid', 'KEY', async () => Response.json({ filename: 'x', filesize: 1, download }));
    assert.deepEqual(await made.link(LINK), { files: [] });
  }
});

test('files are saved under a name the disk takes', () => {
  assert.equal(savedName('../../evil.sh'), '_.._evil.sh');
  assert.equal(savedName('a/b:c?.txt', 'Some: torrent/'), 'Some_ torrent_/a_b_c_.txt');
  assert.equal(savedName('', ''), 'download');
  assert.equal(savedName('.hidden'), 'hidden');
});

test('sites are matched whole, and services by name', () => {
  assert.equal(onSite('https://dl.rapidgator.net/x', ['rapidgator.net']), true);
  assert.equal(onSite('https://rapidgator.net.evil.example/x', ['rapidgator.net']), false);
  assert.equal(onSite('https://example.com', ['com']), false);
  assert.equal(onSite('nonsense', ['example.com']), false);
  assert.equal(isDebrid('torbox'), true);
  assert.equal(isDebrid('constructor'), false);
  assert.equal(debridText('torbox', new DebridError('host'), 'https://www.example.com/x'), 'TorBox doesn’t take links from example.com.');
  assert.equal(debridText('torbox', new DebridError('failed', 'Something\nodd')), 'TorBox: Something odd');
});
