/** Reading magnet links and .torrent files, and talking to the torrent apps as their documentation says. Run with `npm test`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundled first, as the shell is: the modules' imports have no extensions, which Node won't resolve.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
async function load<T>(name: string): Promise<T> {
  const outfile = path.join(dir, `${name}.mjs`);
  await build({ entryPoints: [fileURLToPath(new URL(`../lib/${name}.ts`, import.meta.url))], bundle: true, platform: 'node', format: 'esm', outfile });
  return import(pathToFileURL(outfile).href) as Promise<T>;
}
const { plainText, readMagnet, readTorrentFile } = await load<typeof import('../lib/torrents')>('torrents');
const { TorrentError, changeTorrents, followAdded, problemText, qbittorrent, torrentAddress, transmission } = await load<typeof import('../lib/torrentApps')>('torrentApps');

const HASH = '8c212779b4abde7c6bc608063a0d008b7e40ce32';
const V2 = 'caf1e1c30e81cb361b9ee167c4aa64228a7fa4fa9f6105232b28ad099f3a302e';
const bytes = (text: string) => new TextEncoder().encode(text);

test('a magnet link gives its name and its hashes', () => {
  assert.deepEqual(readMagnet(`magnet:?xt=urn:btih:${HASH.toUpperCase()}&dn=debian-8.1.0-amd64-CD-1.iso&tr=udp%3A%2F%2Ftracker.example%3A80`), { name: 'debian-8.1.0-amd64-CD-1.iso', hashes: [HASH] });
  // Base 32, as older links have it; escaped colons, as some sites write them; v1 and v2 together.
  assert.deepEqual(readMagnet('magnet:?xt=urn:btih:RQQSO6NUVPPHY26GBADDUDIARN7EBTRS')?.hashes, [HASH]);
  assert.deepEqual(readMagnet(`magnet:?dn=Big+Buck+Bunny&xt=urn%3Abtih%3A${HASH}`), { name: 'Big Buck Bunny', hashes: [HASH] });
  assert.deepEqual(readMagnet(`magnet:?xt=urn:btih:${HASH}&xt=urn:btmh:1220${V2}`)?.hashes, [HASH, V2.slice(0, 40)]);
  assert.equal(readMagnet(`magnet:?xt=urn:btih:${HASH}`)?.name, '');
});

test('what isn’t a magnet link for BitTorrent is refused', () => {
  for (const link of ['', 'https://example.com/?magnet:?xt=urn:btih:' + HASH, 'magnet:?dn=nothing', `magnet:?xt=urn:sha1:${HASH}`, `magnet:?xt=urn:btih:${'z'.repeat(40)}`, `magnet:?xt=urn:btih:${HASH}&dn=%E0%A4`, `magnet:?xt=urn:btih:${HASH}\nhttps://example.com`]) {
    assert.equal(readMagnet(link), undefined, link);
  }
  // A range of four billion files is never written out.
  const before = Date.now();
  assert.ok(readMagnet(`magnet:?xt=urn:btih:${HASH}&so=0-4000000000`));
  assert.ok(Date.now() - before < 500);
});

test('names are one line of plain text', () => {
  assert.equal(plainText(' a\u0000b\n\tc  d '), 'a b c d');
  assert.equal(plainText('evil\u202Egpj.exe'), 'evilgpj.exe');
  assert.equal(plainText('x'.repeat(300)).length, 200);
  assert.equal(plainText(['no']), '');
});

test('a .torrent file gives its name, size and hashes', async () => {
  const info = 'd6:lengthi20e4:name8:test.iso12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae';
  const sha1 = [...new Uint8Array(await crypto.subtle.digest('SHA-1', bytes(info)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  assert.deepEqual(await readTorrentFile(bytes(`d8:announce19:http://tracker.test4:info${info}e`)), { name: 'test.iso', hashes: [sha1], size: 20, magnet: `magnet:?xt=urn:btih:${sha1}&dn=test.iso&tr=http%3A%2F%2Ftracker.test` });
  const many = 'd5:filesld6:lengthi3e4:pathl1:aeed6:lengthi4e4:pathl1:beee4:name3:two12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae';
  assert.equal((await readTorrentFile(bytes(`d4:info${many}e`)))?.size, 7);
  // BitTorrent v2: a tree of files, and the start of a SHA-256.
  const v2 = await readTorrentFile(bytes('d4:infod9:file treed1:ad0:d6:lengthi5eeee12:meta versioni2e4:name2:v2ee'));
  assert.deepEqual([v2?.name, v2?.size, v2?.hashes.length, v2?.hashes[0].length], ['v2', 5, 1, 40]);
});

test('a .torrent file becomes a magnet link for a debrid service, unless it is private', async () => {
  const lists = 'l4:spaml12:udp://a:1337el16:javascript://xyzel19:http://tracker.testee';
  const info = 'd6:lengthi20e4:name4:a & b12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaa';
  const magnet = (await readTorrentFile(bytes(`d8:announce19:http://tracker.test13:announce-list${lists}4:info${info.replace('4:a &', '5:a &')}ee`)))?.magnet;
  assert.deepEqual(new URLSearchParams(magnet?.split('?')[1]).getAll('tr'), ['http://tracker.test', 'udp://a:1337']);
  assert.equal(readMagnet(magnet!)?.name, 'a & b');
  assert.equal((await readTorrentFile(bytes(`d4:info${info.replace('4:a &', '5:a &')}7:privatei1eee`)))?.magnet, undefined);
});

test('a file that isn’t a torrent is refused, and never hangs the reader', async () => {
  for (const text of ['', '<!doctype html>', 'de', 'd4:infod4:name1:aee', 'd4:infol-3:ee', 'd4:info', 'd4:info99999999999:a', 'i4', 'l'.repeat(5000), `d${'4:infod'.repeat(500)}`]) {
    assert.equal(await readTorrentFile(bytes(text)), undefined, text.slice(0, 30));
  }
});

test('those added are followed: finished ones are known, removed ones forgotten', () => {
  const added = [{ hashes: ['a', 'a2'], name: 'A' }, { hashes: ['b'], name: 'B' }];
  const row = (hash: string, state: 'downloading' | 'seeding' | 'done') => ({ hash, state, name: hash, progress: 1, size: 1, speed: 0 });
  assert.equal(followAdded(added, [row('b', 'downloading'), row('a2', 'downloading')]), added);
  const next = followAdded(added, [row('a2', 'seeding'), row('b', 'downloading')]);
  assert.deepEqual(next, [{ ...added[0], done: true }, added[1]]);
  assert.equal(followAdded(next, [row('a', 'done'), row('b', 'downloading')]), next);
  assert.deepEqual(followAdded(next, [row('b', 'done')]), [{ ...added[1], done: true }]);
});

test('an address is completed, and keeps no login', () => {
  assert.equal(torrentAddress('qbittorrent', 'localhost:8080'), 'http://localhost:8080');
  assert.equal(torrentAddress('qbittorrent', ' https://me:secret@nas.example/qbt/?a=1#x '), 'https://nas.example/qbt');
  for (const typed of ['localhost:9091', 'http://localhost:9091/transmission/web/', 'http://localhost:9091/transmission/rpc', 'http://localhost:9091/transmission']) {
    assert.equal(torrentAddress('transmission', typed), 'http://localhost:9091/transmission/rpc', typed);
  }
  for (const typed of ['', 'ftp://nas', 'javascript://x', 'http://']) assert.equal(torrentAddress('qbittorrent', typed), undefined, typed);
});

test('a password belongs to the address it was typed for', () => {
  let t = changeTorrents(undefined, { app: 'qbittorrent' });
  assert.deepEqual(t, { app: 'qbittorrent', address: 'http://localhost:8080', username: '', password: '' });
  t = changeTorrents(t, { username: 'admin', password: 'one' });
  t = { ...t!, refused: true, added: [{ hashes: [HASH], name: 'a' }] };
  assert.equal(changeTorrents(t, { address: 'localhost:8080' }), t);
  assert.equal(changeTorrents(t, { address: 'not an address' }), t);
  const moved = changeTorrents(t, { address: 'http://elsewhere.example:8080' });
  assert.deepEqual([moved?.password, moved?.refused, moved?.username, moved?.added?.length], ['', undefined, 'admin', 1]);
  assert.equal(changeTorrents(t, { password: 'two' })?.refused, undefined);
  assert.equal(changeTorrents(t, { app: 'transmission' })?.password, '');
  assert.equal(changeTorrents(t, { app: 'system' })?.address, '');
  assert.equal(changeTorrents(t, { app: 'off' }), undefined);
});

// ---- the apps, answering as their documentation says -----------------------------------

type Call = { url: string; init: RequestInit; body: string };
/** A `fetch` that records what it is asked and answers with `answer`. */
function server(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const { body } = init;
    const call = { url, init, body: body instanceof FormData ? JSON.stringify([...body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : v.name])) : String(body ?? '') };
    calls.push(call);
    return answer(call);
  };
  return { calls, fetch };
}
const problem = (name: string) => (err: unknown) => err instanceof TorrentError && err.problem === name;
const login = { address: 'http://localhost:8080', username: 'admin', password: 'secret' };

/** qBittorrent, before 5.2 or since. */
function fakeQbittorrent({ password = 'secret', since52 = true, banned = false, hostRefused = false } = {}) {
  let session = false;
  return server(({ url, body }) => {
    const path = url.replace('http://localhost:8080/api/v2/', '');
    if (hostRefused) return new Response('Unauthorized', { status: 401 });
    if (path === 'auth/login') {
      if (banned) return new Response('Your IP address has been banned after too many failed authentication attempts.', { status: 403 });
      session = new URLSearchParams(body).get('password') === password;
      if (since52) return new Response(null, { status: session ? 204 : 401 });
      return new Response(session ? 'Ok.' : 'Fails.');
    }
    if (!session) return new Response('Forbidden', { status: 403 });
    if (path === 'app/version') return new Response('v5.2.0');
    if (path === 'app/defaultSavePath') return new Response('/Users/me/Downloads');
    if (path === 'torrents/add') return since52 ? Response.json({ success_count: 1, pending_count: 0, failure_count: 0, added_torrent_ids: [HASH] }) : new Response('Ok.');
    if (path.startsWith('torrents/info')) return Response.json([{ dlspeed: 9681262, upspeed: 512, num_seeds: 12, num_complete: 85, num_leechs: 3, num_incomplete: -1, eta: 87, hash: HASH, name: 'debian-8.1.0-amd64-CD-1.iso', progress: 0.16108787059783936, size: 657457152, state: 'downloading' }]);
    if (path === 'torrents/stop') return new Response(null, { status: since52 ? 200 : 404 });
    return new Response('');
  });
}

test('qBittorrent: one login serves every request, whatever its version', async () => {
  for (const since52 of [true, false]) {
    const { calls, fetch } = fakeQbittorrent({ since52 });
    const app = qbittorrent(login, fetch);
    assert.deepEqual(await Promise.all([app.folder(), app.folder()]), ['/Users/me/Downloads', '/Users/me/Downloads']);
    assert.equal(calls.filter((c) => c.url.endsWith('auth/login')).length, 1);
    assert.ok(calls.every((c) => c.init.redirect === 'manual' && c.init.credentials === 'include'));
    assert.equal(await app.add({ magnet: `magnet:?xt=urn:btih:${HASH}` }, '/Volumes/Big'), since52 ? HASH : undefined);
    assert.equal(calls.at(-1)?.body, JSON.stringify([['urls', `magnet:?xt=urn:btih:${HASH}`], ['savepath', '/Volumes/Big']]));
    assert.deepEqual(await app.list([HASH]), [{ hash: HASH, name: 'debian-8.1.0-amd64-CD-1.iso', state: 'downloading', progress: 0.16108787059783936, size: 657457152, speed: 9681262, up: 512, seeders: { connected: 12, all: 85 }, leechers: { connected: 3, all: undefined }, left: 87 }]);
    // Named pause before 5.0.
    await app.pause(HASH);
    assert.equal(calls.at(-1)?.url.split('/').at(-1), since52 ? 'stop' : 'pause');
    await app.remove(HASH, false);
    assert.equal(calls.at(-1)?.body, `hashes=${HASH}&deleteFiles=false`);
  }
});

test('qBittorrent: a refused password is sent once, and a ban is told apart', async () => {
  for (const since52 of [true, false]) {
    const { calls, fetch } = fakeQbittorrent({ since52, password: 'other' });
    const app = qbittorrent(login, fetch);
    const both = await Promise.allSettled([app.folder(), app.list([HASH])]);
    assert.ok(both.every((r) => r.status === 'rejected' && problem('password')(r.reason)));
    assert.equal(calls.filter((c) => c.url.endsWith('auth/login')).length, 1);
  }
  await assert.rejects(qbittorrent(login, fakeQbittorrent({ banned: true }).fetch).folder(), problem('banned'));
});

test('qBittorrent: the password only goes to an app that asks for it', async () => {
  const cases: Array<[string, () => Response]> = [
    ['notTheApp', () => new Response('<!doctype html>')],
    ['notTheApp', () => new Response('', { status: 404 })],
    ['notTheApp', () => new Response(null, { status: 302, headers: { Location: 'http://elsewhere.example' } })],
    ['address', () => new Response('Unauthorized', { status: 401 })],
    ['offline', () => { throw new TypeError('Failed to fetch'); }],
  ];
  for (const [name, answer] of cases) {
    const { calls, fetch } = server(answer);
    await assert.rejects(qbittorrent(login, fetch).folder(), problem(name));
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].body);
  }
});

/** Transmission, with a login or without, speaking JSON-RPC (4.1 and later) or what came before. */
function fakeTransmission({ password = 'secret', auth = true, old = false } = {}) {
  return server(({ init, body }) => {
    const headers = new Headers(init.headers);
    if (auth && headers.get('Authorization') !== `Basic ${btoa(`admin:${password}`)}`) return new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Transmission"' } });
    if (headers.get('X-Transmission-Session-Id') !== 'id1') return new Response('', { status: 409, headers: { 'X-Transmission-Session-Id': 'id1' } });
    const { jsonrpc, method, params, id } = JSON.parse(body);
    if (old) {
      if (method === 'session-get') return Response.json({ arguments: { 'download-dir': '/dl' }, result: 'success' });
      if (method === 'torrent-add') return Response.json({ arguments: { 'torrent-duplicate': { hashString: HASH, id: 1, name: 'a' } }, result: 'success' });
      if (method === 'torrent-get') return Response.json({ arguments: { torrents: [{ hashString: HASH, name: 'a', status: 0, percentDone: 1, sizeWhenDone: 10, rateDownload: 0, leftUntilDone: 0, metadataPercentComplete: 1, error: 0 }] }, result: 'success' });
      return Response.json({ arguments: {}, result: 'method name not recognized' });
    }
    assert.equal(jsonrpc, '2.0');
    if (method === 'session_get') return Response.json({ jsonrpc, id, result: { download_dir: '/dl' } });
    if (method === 'torrent_add') return Response.json({ jsonrpc, id, result: { torrent_added: { hash_string: HASH, id: 1, name: 'a' } } });
    if (method === 'torrent_get') return Response.json({ jsonrpc, id, result: { torrents: [{ hash_string: params.ids[0], name: 'a', status: 4, percent_done: 0.5, size_when_done: 10, rate_download: 3, rate_upload: 2, eta: -1, tracker_stats: [{ seeder_count: -1, leecher_count: 4 }, { seeder_count: 7, leecher_count: 1 }], left_until_done: 5, metadata_percent_complete: 1, error: 0 }] } });
    if (method === 'torrent_stop') return Response.json({ jsonrpc, id, error: { code: 7, message: 'HTTP error from backend service', data: { error_string: 'No such torrent' } } });
    return Response.json({ jsonrpc, id, result: {} });
  });
}

test('Transmission: the session id and the login are given when asked for', async () => {
  const { calls, fetch } = fakeTransmission();
  const app = transmission({ ...login, address: 'http://localhost:9091/transmission/rpc' }, fetch);
  assert.equal(await app.folder(), '/dl');
  assert.equal(new Headers(calls[0].init.headers).get('Authorization'), null);
  assert.equal(calls.length, 3);
  assert.equal(await app.add({ file: bytes('d4:infodee') }, '/Volumes/Big'), HASH);
  assert.deepEqual(JSON.parse(calls.at(-1)!.body).params, { metainfo: btoa('d4:infodee'), download_dir: '/Volumes/Big' });
  assert.deepEqual(await app.list([HASH]), [{ hash: HASH, name: 'a', state: 'downloading', progress: 0.5, size: 10, speed: 3, up: 2, seeders: { all: 7 }, leechers: { all: 4 }, left: undefined }]);
  assert.equal(calls.length, 5);
  await app.remove(HASH, true);
  assert.deepEqual(JSON.parse(calls.at(-1)!.body).params, { ids: [HASH], delete_local_data: true });
  // Its own words reach the person.
  const err = await app.pause(HASH).catch((e) => e);
  assert.equal(problemText('transmission', 'http://localhost:9091/transmission/rpc', err), 'Transmission: No such torrent');
});

test('Transmission 4.0 and before are spoken to in their own words', async () => {
  const { calls, fetch } = fakeTransmission({ old: true, auth: false });
  const app = transmission({ address: 'http://localhost:9091/transmission/rpc', username: '', password: '' }, fetch);
  assert.equal(await app.folder(), '/dl');
  assert.equal(await app.add({ magnet: `magnet:?xt=urn:btih:${HASH}` }, '/x'), HASH);
  assert.deepEqual(JSON.parse(calls.at(-1)!.body), { method: 'torrent-add', arguments: { filename: `magnet:?xt=urn:btih:${HASH}`, 'download-dir': '/x' } });
  assert.deepEqual((await app.list([HASH]))[0].state, 'done');
});

test('Transmission: refusals', async () => {
  const { calls, fetch } = fakeTransmission({ password: 'other' });
  await assert.rejects(transmission(login, fetch).folder(), problem('password'));
  assert.equal(calls.length, 2);
  await assert.rejects(transmission(login, server(() => new Response('', { status: 421 })).fetch).folder(), problem('address'));
  await assert.rejects(transmission(login, server(() => new Response('', { status: 403 })).fetch).folder(), problem('address'));
  // Another program that wants a login doesn't get this one.
  const other = server(() => new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="NAS"' } }));
  await assert.rejects(transmission(login, other.fetch).folder(), problem('notTheApp'));
  assert.ok(other.calls.every((c) => !new Headers(c.init.headers).has('Authorization')));
});

test('nothing answering is told by whether the app is open', () => {
  const offline = new TorrentError('offline');
  assert.match(problemText('qbittorrent', login.address, offline, false), /isn’t open/);
  assert.match(problemText('qbittorrent', login.address, offline, true), /is open, but nothing answers at localhost:8080/);
  assert.match(problemText('qbittorrent', login.address, offline), /^Nothing answers at localhost:8080/);
});
