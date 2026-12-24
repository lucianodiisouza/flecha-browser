/** Downloads through several connections: which connections count, who fetches what, and the engine itself. Run with `npm test`. */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundled first, as the host is: the imports have no extensions, which Node won't resolve.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const outfile = path.join(dir, 'fastDownloads.cjs');
await build({
  stdin: {
    contents: ['native-host/connections', 'native-host/fastDownload', 'native-host/pieces', 'shared/fastDownloads', 'shell/lib/fastDownload'].map((m) => `export * from './${m}';`).join('\n'),
    resolveDir: fileURLToPath(new URL('../../', import.meta.url)),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
});
const {
  FastDownload, Pieces, canSpeedUp, comesInPieces, connectionsFrom, curlConfig, hasProxy, isPublic, isSwitchedOn, judge, numbered, parseInterfaces, parseRoutes, parseServices, pieceSize, readHead, safePath, sentAlong, throughTunnel, unlessShared, usesOwnDns, validatorOf,
} = (await import(pathToFileURL(outfile).href)).default as typeof import('../../native-host/connections') & typeof import('../../native-host/fastDownload') & typeof import('../../native-host/pieces') & typeof import('../../shared/fastDownloads') & typeof import('../lib/fastDownload');

// ---- the connections, from what macOS prints --------------------------------------------

const ORDER = `An asterisk (*) denotes that a network service is disabled.
(1) USB 10/100/1000 LAN
(Hardware Port: USB 10/100/1000 LAN, Device: en8)

(2) Wi-Fi
(Hardware Port: Wi-Fi, Device: en0)

(3) My phone
(Hardware Port: iPhone USB, Device: en7)

(*) Thunderbolt Bridge
(Hardware Port: Thunderbolt Bridge, Device: bridge0)

(4) Pixel 8
(Hardware Port: Pixel 8, Device: en9)

(5) NordVPN - NordLynx
(Hardware Port: com.nordvpn.NordVPN, Device: )
`;
const IFCONFIG = `lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
	inet 127.0.0.1 netmask 0xff000000
en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500 index 14
	eflags=442008d8<PROBE_CONNECTIVITY,ADV_REPORT,ACCEPT_RTADV,TXSTART,ARPLL,NOACKPRI>
	inet6 fe80::1446:f043:7ab5:9773%en0 prefixlen 64 secured scopeid 0xe
	inet 192.168.1.20 netmask 0xffffff00 broadcast 192.168.1.255
	inet6 2001:620:618:598::a1a prefixlen 64 dynamic
	status: active
	type: Wi-Fi
en7: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500 index 20
	eflags=409068c0<ADV_REPORT,ACCEPT_RTADV,TXSTART,NOAUTONX,EXPENSIVE>
	inet 172.20.10.4 netmask 0xfffffff0 broadcast 172.20.10.15
	status: active
en8: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500 index 21
	inet 169.254.10.4 netmask 0xffff0000 broadcast 169.254.255.255
	status: active
utun8: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1280 index 33
	inet 100.123.32.69 --> 100.123.32.69 netmask 0xffffffff
`;
const routes = (...lines: string[]) => `Routing tables\n\nInternet:\nDestination        Gateway            Flags               Netif Expire\n${lines.join('\n')}\n`;
const DEFAULT = 'default            192.168.1.1        UGScg                 en0';
const PHONE = 'default            172.20.10.1        UGScIg                en7';
const WIRED = 'default            link#21            UCSIg                 en8      !';
const LOCAL = ['127                127.0.0.1          UCS                   lo0', '169.254            link#14            UCS                   en0      !', '192.168.1          link#14            UCS                   en0      !', '224.0.0/4          link#33            UmCS                utun8'];
/** On for its own network only, as Tailscale is without an exit node. */
const TAILNET = ['default            link#33            UCSIg               utun8', '100.100.100.100/32 link#33            UCS                 utun8'];
const SIX = '\nInternet6:\nDestination                             Gateway                                 Flags               Netif Expire\ndefault                                 fe80::1%en0                             UGcg                  en0\ndefault                                 fe80::%utun0                            UGcIg               utun0\nff00::/8                                ::1                                     UmCI                  lo0\n';

const services = parseServices(ORDER);
const connections = (table: string) => connectionsFrom(services, parseInterfaces(IFCONFIG), parseRoutes(table));

test('the connections are those with hardware, by the names in System Settings', () => {
  assert.deepEqual(services.map((s) => [s.name, s.device]), [['USB 10/100/1000 LAN', 'en8'], ['Wi-Fi', 'en0'], ['My phone', 'en7'], ['Pixel 8', 'en9']]);
});

test('a connection counts with an address and a router', () => {
  const found = connections(routes(DEFAULT, PHONE, WIRED, ...LOCAL, ...TAILNET) + SIX);
  assert.deepEqual(found.map((c) => [c.device, c.active, c.v4, c.v6]), [
    // Plugged into something that gave it no address.
    ['en8', false, false, false],
    ['en0', true, true, true],
    ['en7', true, true, false],
    ['en9', false, false, false],
  ]);
  assert.equal(connections(routes(DEFAULT, ...LOCAL)).find((c) => c.device === 'en7')!.active, false, 'no router');
});

test('mobile data waits to be switched on, under whatever name', () => {
  const found = connections(routes(DEFAULT, PHONE));
  assert.deepEqual(found.map((c) => c.metered), [false, false, true, true]);
  assert.deepEqual(found.map((c) => isSwitchedOn(c, {})), [true, true, false, false]);
  const [wired, wifi, phone] = found;
  assert.ok(isSwitchedOn(phone, { [phone.key]: true }));
  assert.ok(!isSwitchedOn(wifi, { [wifi.key]: false }));
  assert.ok(isSwitchedOn({ ...wired, key: 'constructor' }, {}));
  // Wi-Fi switched on at home isn't Wi-Fi from a phone's hotspot.
  const [, hotspot] = connectionsFrom(services, parseInterfaces(IFCONFIG.replace('ARPLL,NOACKPRI', 'EXPENSIVE')), parseRoutes(routes(DEFAULT)));
  assert.ok(hotspot.metered && !isSwitchedOn(hotspot, { [wifi.key]: true }));
});

test('a VPN is in the way when everything goes through it', () => {
  const through = (...lines: string[]) => throughTunnel(parseRoutes(routes(...lines)), services);
  assert.equal(through(DEFAULT, PHONE, ...LOCAL, ...TAILNET), false);
  assert.equal(throughTunnel(parseRoutes(routes(DEFAULT, ...LOCAL) + SIX), services), false);
  assert.equal(through('default            link#33            UCSg                utun8', DEFAULT.replace('UGScg', 'UGScIg'), ...LOCAL), true);
  // OpenVPN's way: the default route stays, two halves go before it.
  assert.equal(through(DEFAULT, '0/1                10.8.0.1           UGSc                utun4', '128.0/1            10.8.0.1           UGSc                utun4'), true);
  assert.equal(through(DEFAULT, '8/5                10.8.0.1           UGSc                 ppp0'), true);
  // Only IPv6 goes through it.
  assert.equal(throughTunnel(parseRoutes(routes(DEFAULT) + SIX.replace('fe80::1%en0                             UGcg                  en0', 'fe80::1                                 UGcg                utun5')), services), true);
  assert.equal(through(...LOCAL), true, 'no default route: not known');
  assert.equal(throughTunnel(parseRoutes(''), services), true, 'nothing to read: not known');
});

test('any proxy is in the way, and so is an answer that isn’t one', () => {
  assert.equal(hasProxy('<dictionary> {\n}\n'), false);
  assert.equal(hasProxy('<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n  }\n  FTPPassive : 1\n  HTTPEnable : 0\n  HTTPSEnable : 0\n}\n'), false);
  for (const key of ['HTTPEnable', 'HTTPSEnable', 'SOCKSEnable', 'ProxyAutoConfigEnable', 'ProxyAutoDiscoveryEnable']) assert.equal(hasProxy(`<dictionary> {\n  ${key} : 1\n}\n`), true, key);
  assert.equal(hasProxy(''), true);
});

test('only servers on the internet: a private address is another machine on another connection', () => {
  for (const address of ['93.184.215.14', '2606:4700::6810:1']) assert.ok(isPublic(address), address);
  for (const address of ['192.168.1.10', '10.0.0.4', '127.0.0.1', '100.100.100.100', '169.254.1.1', '::1', 'fe80::1', 'fd7a::1', '::ffff:10.0.0.4', 'localhost', '']) assert.ok(!isPublic(address), address);
});

test('the Mac’s own DNS is only asked when Chromium may ask it too', () => {
  for (const state of ['{}', '{"dns_over_https":{"mode":"automatic"}}', '{"dns_over_https":{"mode":"off"}}']) assert.ok(usesOwnDns(state), state);
  for (const state of ['{"dns_over_https":{"mode":"secure","templates":"https://dns.quad9.net/dns-query"}}', '', 'null']) assert.ok(!usesOwnDns(state), state);
});

// ---- the pieces ---------------------------------------------------------------------------

test('pieces cover the file once, and what is missing of one goes to the next to ask', () => {
  const pieces = new Pieces(10_000_000, 4_000_000);
  const speed = () => 1;
  const [a, b, c] = [pieces.take(0, speed)!, pieces.take(0, speed)!, pieces.take(0, speed)!];
  assert.deepEqual([a, b, c], [{ at: 0, end: 4_000_000 }, { at: 4_000_000, end: 8_000_000 }, { at: 8_000_000, end: 10_000_000 }]);
  a.at = 1_000_000;
  pieces.giveBack(a);
  assert.deepEqual(pieces.take(0, speed), { at: 1_000_000, end: 4_000_000 });
  b.at = b.end;
  pieces.giveBack(b);
});

test('at the end the faster connection takes part of what the slower one has', () => {
  const pieces = new Pieces(40_000_000, 40_000_000);
  const slow = pieces.take(1_000_000, () => 0)!;
  const share = pieces.take(3_000_000, () => 1_000_000)!;
  assert.deepEqual([slow, share], [{ at: 0, end: 10_000_000 }, { at: 10_000_000, end: 40_000_000 }]);
  // Next to nothing left, but at a crawl: all of it. Not back again to the slow one, though.
  slow.at = slow.end - 200_000;
  assert.equal(pieces.take(3_000_000, (p) => (p === slow ? 100_000 : 3_000_000))?.end, 40_000_000);
  assert.deepEqual(new Pieces(1, 1).take(0, () => 0), { at: 0, end: 1 });
  const last = new Pieces(200_000, 200_000);
  const crawling = last.take(1, () => 0)!;
  assert.equal(last.take(3_000_000, () => 100_000), undefined, 'two seconds left');
  assert.deepEqual(last.take(3_000_000, () => 1_000), { at: 0, end: 200_000 });
  assert.equal(crawling.end, 0);
  assert.equal(last.take(1_000, () => 3_000_000), undefined);
});

test('pieces are between 4 and 64 MB', () => {
  assert.deepEqual([20e6, 320 * 2 ** 20, 50e9].map((n) => pieceSize(n) / 2 ** 20), [4, 20, 64]);
});

// ---- what curl is told and what it answers --------------------------------------------------

const job = { url: 'https://example.com/a[1-3]{b}.iso?t="x"', headers: [['Cookie', 'a="1\\2"; b=3'], ['Referer', 'https://example.com/']] as Array<[string, string]>, validator: { etag: '"v1"' } };

test('curl’s config', () => {
  assert.deepEqual(curlConfig(job, 'en7', ['93.184.215.14', '2606:4700::1'], 100, 200).split('\n').slice(0, 11), [
    'url = "https://example.com/a[1-3]{b}.iso?t=\\"x\\""',
    'globoff',
    'proto = "=https"',
    'interface = "if!en7"',
    'noproxy = "*"',
    'resolve = "example.com:443:93.184.215.14,[2606:4700::1]"',
    'range = "100-199"',
    'header = "If-Range: \\"v1\\""',
    'header = "Accept-Encoding: identity"',
    'header = "Cookie: a=\\"1\\\\2\\"; b=3"',
    'header = "Referer: https://example.com/"',
  ]);
  // A line of its own would be an option of its own.
  assert.throws(() => curlConfig({ ...job, headers: [['Cookie', 'a=1\noutput = "/tmp/x"']] }, 'en7', [], 0, 1));
  assert.ok(!curlConfig(job, 'en7', ['93.184.215.14'], 0, 1).includes('location'), 'no redirects: the cookies are for this host');
});

test('an answer’s head, after any interim ones', () => {
  assert.equal(readHead(Buffer.from('HTTP/1.1 206 Partial Content\r\nETag: "v1"\r\n')), undefined);
  const { head, rest } = readHead(Buffer.from('HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\nHTTP/2 206 \r\nETag: "v1"\r\nContent-Range: bytes 0-1/9\r\n\r\nab'))!;
  assert.deepEqual([head.status, head.headers.get('etag'), head.headers.get('content-range'), rest.toString()], [206, '"v1"', 'bytes 0-1/9', 'ab']);
});

test('only the piece asked for, of the same file, is good', () => {
  const file = { validator: { etag: '"v1"' }, total: 1000 };
  const answer = (status: number, headers: Record<string, string> = {}) => judge({ status, headers: new Map(Object.entries({ etag: '"v1"', 'content-range': 'bytes 100-199/1000', ...headers })) }, file, 100, 200);
  assert.equal(answer(206), 'ok');
  assert.equal(answer(206, { 'content-encoding': 'identity' }), 'ok');
  for (const headers of [{ etag: '"v2"' }, { 'content-range': 'bytes 101-199/1000' }, { 'content-range': 'bytes 100-199/1001' }, { 'content-range': 'bytes 100-199/*' }, { 'content-encoding': 'gzip' }]) assert.equal(answer(206, headers), 'other', JSON.stringify(headers));
  for (const status of [200, 302, 412, 416]) assert.equal(answer(status), 'other', String(status));
  for (const status of [403, 429, 503]) assert.equal(answer(status), 'refused', String(status));
  const dated = { validator: { lastModified: 'Tue, 29 Oct 2024 14:03:19 GMT' }, total: 10 };
  assert.equal(judge({ status: 206, headers: new Map([['content-range', 'bytes 0-9/10'], ['last-modified', 'Tue, 29 Oct 2024 14:03:19 GMT']]) }, dated, 0, 10), 'ok');
  assert.equal(judge({ status: 206, headers: new Map([['content-range', 'bytes 0-9/10']]) }, dated, 0, 10), 'other');
});

// ---- which downloads -----------------------------------------------------------------------

const headers = { 'content-length': '50000000', etag: '"v1"' };
const answer = { url: 'https://example.com/a.iso', method: 'GET', secure: true, status: 200, headers, sent: [] };

test('a file is known by a strong ETag or an old enough date', () => {
  const date = 'Thu, 24 Dec 2026 15:37:32 GMT';
  assert.deepEqual(validatorOf({ etag: '"v1"' }), { etag: '"v1"' });
  assert.equal(validatorOf({ etag: 'W/"v1"' }), undefined);
  assert.deepEqual(validatorOf({ etag: 'W/"v1"', 'last-modified': 'Tue, 29 Oct 2024 14:03:19 GMT', date }), { lastModified: 'Tue, 29 Oct 2024 14:03:19 GMT' });
  assert.equal(validatorOf({ 'last-modified': 'Thu, 24 Dec 2026 15:37:00 GMT', date }), undefined);
  assert.equal(validatorOf({}), undefined);
});

test('which answers can come in pieces', () => {
  assert.ok(comesInPieces(answer));
  for (const no of [
    { method: 'POST' },
    { status: 206 },
    { secure: false },
    { headers: { ...headers, 'content-length': '5000000' } },
    { headers: { etag: '"v1"' } },
    { headers: { ...headers, 'content-encoding': 'gzip' } },
    { headers: { ...headers, 'accept-ranges': 'none' } },
    { headers: { ...headers, etag: 'W/"v1"' } },
  ]) assert.ok(!comesInPieces({ ...answer, ...no }), JSON.stringify(no));
});

test('the host sends what Chromium sent, but no password', () => {
  const cookie = { name: 'Cookie', value: 'sid=1' };
  assert.deepEqual(sentAlong([cookie, { name: 'user-agent', value: 'Flecha' }, { name: 'Authorization', value: 'Basic bWU6bWU=' }, { name: 'Accept-Encoding', value: 'gzip' }], 'other'), [['Cookie', 'sid=1'], ['user-agent', 'Flecha']]);
  assert.deepEqual(sentAlong(undefined, 'Flecha'), [['User-Agent', 'Flecha']]);
});

test('two accounts asking for the same file at once: neither gets the other’s cookies', () => {
  const as = (who: string) => ({ ...answer, sent: [['Cookie', `sid=${who}`]] as Array<[string, string]> });
  assert.ok(comesInPieces(unlessShared(as('me'))));
  assert.ok(comesInPieces(unlessShared(as('me'), as('me'))));
  const both = unlessShared(as('work'), as('me'));
  assert.ok(!comesInPieces(both));
  assert.ok(!comesInPieces(unlessShared(as('work'), both)));
});

test('a download Chromium has something against is left to it', () => {
  const item = { state: 'in_progress', paused: false, incognito: false, danger: 'safe', filename: '/Users/me/Downloads/a.iso', totalBytes: 50000000 } as Parameters<typeof canSpeedUp>[0];
  assert.ok(canSpeedUp(item, answer));
  assert.ok(canSpeedUp({ ...item, danger: 'accepted' } as typeof item, answer));
  for (const no of [{ danger: 'file' }, { danger: 'url' }, { incognito: true }, { paused: true }, { state: 'complete' }, { filename: '' }, { totalBytes: 50000001 }]) assert.ok(!canSpeedUp({ ...item, ...no } as typeof item, answer), JSON.stringify(no));
});

test('file names stay in their folder', { skip: process.platform === 'win32' }, () => {
  assert.equal(safePath('/Users/me/Downloads/a (1).iso'), '/Users/me/Downloads/a (1).iso');
  assert.equal(safePath('/Users/me/Downloads/.a:b.iso'), '/Users/me/Downloads/a_b.iso');
  for (const no of ['a.iso', '../a.iso', '/Users/me/Downloads/../a.iso', '/Users/me/Downloads/', '/Users/me/Downloads/..']) assert.throws(() => safePath(no), no);
  assert.deepEqual([numbered('/d/a.iso', 0), numbered('/d/a.iso', 1), numbered('/d/a.tar.gz', 2), numbered('/d/README', 1)], ['/d/a.iso', '/d/a (1).iso', '/d/a (2).tar.gz', '/d/README (1)']);
});

// ---- the engine, with macOS's own curl and a server on this Mac ------------------------------

test('a file comes whole through two connections, or not at all', { skip: process.platform !== 'darwin', timeout: 60_000 }, async () => {
  const body = randomBytes(24_000_000);
  let etag = '"v1"';
  let slow = 0;
  const sources = new Set<string>();
  const server = http.createServer(async (req, res) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range!)!.map(Number);
    if (req.headers['if-range'] !== etag) return res.writeHead(200, { etag, 'content-length': body.length }).end(body);
    sources.add(req.socket.remoteAddress!);
    res.writeHead(206, { etag, 'content-range': `bytes ${from}-${to}/${body.length}`, 'content-length': to - from + 1 });
    if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
    res.end(body.subarray(from, to + 1));
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const six = http.createServer((req, res) => server.emit('request', req, res));
  const { port, family } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => six.listen(port, family === 'IPv6' ? '127.0.0.1' : '::1', resolve));
  const folder = path.join(dir, 'downloads');
  fs.mkdirSync(folder);
  const lane = (name: string, v4: boolean) => ({ key: name, name, device: 'lo0', active: true, metered: false, v4, v6: !v4 });
  const get = async (during?: (download: InstanceType<typeof FastDownload>) => void, addresses = ['127.0.0.1', '::1']) => {
    let last: { state: string; path?: string; reason?: string } | undefined;
    const download = new FastDownload(
      { id: '1', url: `http://localhost:${port}/a.iso`, headers: [], validator: { etag: '"v1"' }, total: body.length, path: path.join(folder, 'a.iso'), choices: {} },
      (update) => {
        last = update;
        if (update.state === 'running') download.adopt();
      },
      { read: async () => ({ connections: [lane('four', true), lane('six', false)] }), direct: async () => true, allowed: () => true, lookUp: async () => addresses },
    );
    during?.(download);
    await download.run();
    return last!;
  };
  try {
    const first = await get();
    assert.equal(first.path, path.join(folder, 'a.iso'), first.reason);
    assert.equal(createHash('sha256').update(fs.readFileSync(first.path!)).digest('hex'), createHash('sha256').update(body).digest('hex'));
    assert.equal(sources.size, 2);
    assert.equal((await get()).path, path.join(folder, 'a (1).iso'), 'what is there stays');

    assert.equal((await get(undefined, ['127.0.0.1'])).reason, 'Fewer than two connections', 'the other one has no address to go to');

    slow = 300;
    assert.deepEqual(await get((download) => setTimeout(() => download.stopNow(), 500)), { state: 'failed', reason: 'Stopped' });
    setTimeout(() => (etag = '"v2"'), 500);
    assert.equal((await get()).state, 'failed');
    etag = '"v1"';
    fs.chmodSync(folder, 0o555);
    assert.match((await get()).reason!, /EACCES/, 'a folder macOS keeps it out of');
    fs.chmodSync(folder, 0o755);
    assert.deepEqual(fs.readdirSync(folder).sort(), ['a (1).iso', 'a.iso'], 'no partial file is left');
  } finally {
    server.close();
    six.close();
    server.closeAllConnections();
    six.closeAllConnections();
  }
});
