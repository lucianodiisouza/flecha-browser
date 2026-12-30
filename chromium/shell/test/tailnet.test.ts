/** What belongs to a Tailscale network, and the rules that keep it to some tabs (shared/tailnet.ts, lib/tailnetRules.ts). Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { addressIn, BARE_NAMES, cleanAddress, coveredBy, covers, deviceTyped, deviceUrl, INSIDE_IPV6, isBareName, parseStatus, RANGES, tailnetAddresses, urlPattern, withoutPublicName } from '../../shared/tailnet.ts';
import { ruledOut, type StandIn } from './fixtures/standInChrome.ts';
import { statusJson } from './fixtures/tailnet.ts';

const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../lib/tailnetRules.ts', import.meta.url))], bundle: true, format: 'iife', globalName: 'rules', write: false, logLevel: 'silent' });
const { allowances, refusals, tailnetScript } = new Function(`${outputFiles[0].text}; return rules;`)() as typeof import('../lib/tailnetRules');

const tailnet = parseStatus(statusJson()).tailnet!;
const matches = (address: string, url: string) => new RegExp(urlPattern(address), 'i').test(url);

test('Tailscale’s own ranges, at their edges', () => {
  const [v4, v6] = RANGES;
  for (const ip of ['100.64.0.0', '100.64.0.1', '100.99.255.7', '100.100.100.100', '100.127.255.255']) {
    assert.equal(covers(v4, ip), true, ip);
    for (const url of [`http://${ip}/`, `https://${ip}:8443/x?y`, `ws://${ip}`, `http://me:pw@${ip}/`, `http://${ip}#x`]) assert.equal(matches(v4, url), true, url);
  }
  for (const ip of ['100.63.255.255', '100.128.0.0', '100.6.0.1', '10.64.0.1', '200.64.0.1', '1.100.64.1']) {
    assert.equal(covers(v4, ip), false, ip);
    assert.equal(matches(v4, `http://${ip}/`), false, ip);
  }
  // Only as the host, not somewhere in an address.
  for (const url of ['https://example.com/?to=http://100.64.0.1/', 'https://100.64.0.1.example.com/', 'https://example.com/100.64.0.1/', 'https://example.com#@100.64.0.1/']) assert.equal(matches(v4, url), false, url);
  for (const ip of ['[fd7a:115c:a1e0::1]', '[fd7a:115c:a1e0:ab12:4843:cd96:6258:b240]', 'fd7a:115c:a1e0::']) assert.equal(covers(v6, ip), true, ip);
  for (const ip of ['[fd7a:115c:a1e1::1]', '[fd7a:115c::1]', '[2001:db8::1]']) {
    assert.equal(covers(v6, ip), false, ip);
    assert.equal(matches(v6, `http://${ip}/`), false, ip);
  }
  assert.equal(matches(v6, 'https://[fd7a:115c:a1e0::1]:8443/'), true);
});

test('an IPv4 address inside an IPv6 one is the same address', () => {
  assert.equal(covers(RANGES[0], '[::ffff:6440:1]'), true);
  assert.equal(covers(RANGES[0], '::ffff:100.64.0.1'), true);
  assert.match(new URL('http://[::ffff:100.64.0.1]/').href, new RegExp(INSIDE_IPV6));
});

test('patterns take in every address of a range, and for IPv4 no other', () => {
  for (const range of ['10.0.0.0/8', '172.16.0.0/12', '192.168.1.0/24', '192.168.1.128/25', '10.20.30.40', '10.9.0.0/17', '10.96.0.0/11', '8.0.0.0/9']) {
    for (let i = 0; i < 4000; i++) {
      const near = range.split('/')[0].split('.').map(Number);
      const ip = near.map((byte) => (Math.random() < 0.5 ? byte : Math.floor(Math.random() * 256))).join('.');
      assert.equal(matches(range, `http://${ip}/`), covers(range, ip), `${range} ${ip}`);
    }
  }
  for (const [range, inside, outside] of [
    ['fd00:1:2::/64', ['fd00:1:2::5', 'fd00:1:2:0:9::1'], ['fd00:1:3::5', 'fd01:1:2::5']],
    ['fc00::/7', ['fc00::1', 'fd12:3456::1', 'fdff::'], ['fe80::1', '2001:db8::1', 'fb00::1']],
    ['fe80::/10', ['fe80::1', 'febf::1'], ['fec0::1', 'fd00::1']],
    ['2001:db8:a000::/35', ['2001:db8:a000::1', '2001:db8:bfff::1'], ['2001:db8:c000::1', '2001:db9::1']],
    ['fd00::7', ['fd00::7'], ['fd00::8', 'fd00::70']],
  ] as Array<[string, string[], string[]]>) {
    for (const ip of inside) assert.ok(covers(range, ip) && matches(range, new URL(`http://[${ip}]/`).href), `${range} ${ip}`);
    for (const ip of outside) assert.ok(!covers(range, ip) && !matches(range, new URL(`http://[${ip}]/`).href), `${range} ${ip}`);
  }
});

test('names: with those under them, a name without a dot alone, and never a part of one', () => {
  assert.equal(covers('made-up.ts.net', 'nas.made-up.ts.net'), true);
  assert.equal(covers('made-up.ts.net', 'NAS.Made-Up.ts.net.'), true);
  assert.equal(covers('made-up.ts.net', 'made-up.ts.net'), true);
  assert.equal(covers('made-up.ts.net', 'not-made-up.ts.net'), false);
  assert.equal(covers('made-up.ts.net', 'made-up.ts.net.example.com'), false);
  assert.equal(covers('nas', 'nas'), true);
  assert.equal(covers('com', 'example.com'), false);
  for (const name of ['nas', 'NAS.', 'my-nas']) assert.equal(isBareName(name), true, name);
  for (const name of ['localhost', 'nas.local', '[::1]', '::1', '10.0.0.1', '']) assert.equal(isBareName(name), false, name);
  for (const url of ['http://nas/', 'https://nas:5001/x', 'http://nas', 'ws://me@nas./']) assert.match(url, new RegExp(BARE_NAMES), url);
  for (const url of ['http://nas.local/', 'http://10.0.0.1/', 'http://[fd00::1]/', 'https://example.com/?x=http://nas/']) assert.doesNotMatch(url, new RegExp(BARE_NAMES), url);
});

test('addresses as they are typed', () => {
  for (const [typed, clean] of [
    ['192.168.1.0/24', '192.168.1.0/24'], ['192.168.1.77/24', '192.168.1.0/24'], ['192.168.1.20', '192.168.1.20'], ['192.168.1.20/32', '192.168.1.20'], [' http://NAS.local:5000/photos ', 'nas.local'],
    ['192.168.1.20:8080', '192.168.1.20'], ['http://192.168.1.20/admin', '192.168.1.20'], ['*.home.arpa', 'home.arpa'], ['nas', 'nas'], ['[fd00::1]:80', 'fd00::1'], ['FD00:0:0:0::/8', 'fd00::/8'], ['nas.localhost', 'nas.localhost'],
  ]) assert.equal(cleanAddress(typed), clean, typed);
  // Half of the internet, this computer, or not an address at all.
  for (const typed of ['', '0.0.0.0/0', '10.0.0.0/4', '::/0', '192.168.1.0/33', '192.168.1', '192.168.1.300', 'localhost', '127.0.0.1', '::1', 'two words', 'na_s!', '<b>', 'http://']) assert.equal(cleanAddress(typed), undefined, typed);
});

test('`tailscale status --json`: devices, suffix, subnets, and nothing that can’t be a name', () => {
  assert.equal(parseStatus(statusJson()).state, 'on');
  assert.deepEqual(tailnet.devices.map(({ name, online }) => [name, online]), [['desk', true], ['nas', true], ['router', false], ['photos', true]]);
  assert.deepEqual(tailnet.subnets.sort(), ['10.20.0.0/16', 'fd00:1:2::/64']);
  assert.deepEqual([tailnet.suffix, tailnet.names], ['made-up.ts.net', true]);
  const addresses = tailnetAddresses(tailnet);
  for (const host of ['100.64.0.2', 'nas.made-up.ts.net', 'new.made-up.ts.net', 'photos.someone-else.ts.net', '10.20.3.4', 'wiki.example.internal']) assert.equal(coveredBy(addresses, host), true, host);
  // Someone's public site on Tailscale (Funnel), and the internet behind the exit node.
  for (const host of ['blog.someone-else.ts.net', '8.8.8.8', '10.21.0.1', 'example.internal']) assert.equal(coveredBy(addresses, host), false, host);
  assert.deepEqual(['nas', 'nas.made-up.ts.net', '100.64.0.7', 'wiki.example.internal', 'nobody'].map((host) => addressIn(tailnet, host)), ['100.64.0.2', '100.64.0.2', '100.64.0.7', '100.64.0.9', undefined]);
});

test('its other states, and answers that aren’t one', () => {
  const state = (BackendState: string) => parseStatus(statusJson({ BackendState })).state;
  assert.deepEqual(['NeedsLogin', 'NeedsMachineAuth', 'Stopped', 'Starting', 'NoState', 'Something new'].map(state), ['signin', 'starting', 'off', 'starting', 'starting', 'starting']);
  for (const answer of ['', 'null', '[]', '{}', 'Tailscale is stopped.']) assert.throws(() => parseStatus(answer), undefined, answer);
  const bare = parseStatus('{"BackendState":"NeedsLogin","Peer":null,"CurrentTailnet":null,"Self":{"DNSName":"","TailscaleIPs":null}}');
  assert.deepEqual([bare.state, bare.tailnet], ['signin', undefined]);
});

test('a network that isn’t known keeps what every one has, and one with too many subnets all private addresses', () => {
  for (const host of ['100.64.0.1', 'fd7a:115c:a1e0::9', 'nas.whoever.ts.net']) assert.equal(coveredBy(tailnetAddresses(undefined), host), true, host);
  const wide = tailnetAddresses({ ...tailnet, subnets: Array.from({ length: 900 }, (_, i) => `10.${i >> 8}.${i & 255}.0/24`) });
  assert.ok(wide.length < 20 && coveredBy(wide, '10.200.0.1') && coveredBy(wide, '192.168.4.4'));
});

test('a device by its name in the command bar', () => {
  const devices = tailnet.devices.map((device) => ({ name: device.name, url: deviceUrl(tailnet, device) }));
  assert.deepEqual(['nas', 'NAS:5000', 'nas/photos?x=1', 'nas:80/a'].map((typed) => deviceTyped(typed, devices)?.url), ['http://nas/', 'http://nas:5000', 'http://nas/photos?x=1', 'http://nas:80/a']);
  for (const typed of ['na', 'nas photos', 'nas.com', 'nas:port', '']) assert.equal(deviceTyped(typed, devices), undefined, typed);
  assert.equal(deviceUrl({ ...tailnet, names: false }, tailnet.devices[1]), 'http://100.64.0.2/');
  // Shared from another network: this one's short names don't lead there.
  assert.equal(deviceUrl(tailnet, tailnet.devices[3]), 'http://photos.someone-else.ts.net/');
  assert.equal(deviceUrl({ ...tailnet, names: false }, { ...tailnet.devices[1], addresses: ['fd7a:115c:a1e0::2'] }), 'http://[fd7a:115c:a1e0::2]/');
  for (const url of ['https://nas.made-up.ts.net/', 'http://nas/', 'http://wiki.example.internal/', 'http://100.64.0.2/']) assert.equal(withoutPublicName(tailnet, url), undefined, url);
});

test('rules: refused to every tab, to requests of no tab, and allowed to the tabs that may', () => {
  const network = tailnetAddresses(tailnet);
  const rules: StandIn['rules'] = new Map();
  const set = (allowed: Parameters<typeof allowances>[0]) => {
    rules.clear();
    for (const rule of [...refusals([...network, '192.168.1.0/24'], ['printer']), ...allowances(allowed)]) {
      assert.ok(!rules.has(rule.id));
      rules.set(rule.id, rule);
    }
  };
  set([{ addresses: network, bareNames: true, tabIds: [1, 2] }, { addresses: ['192.168.1.0/24'], tabIds: [2] }]);
  const out = (url: string, tabId: number, type?: string) => ruledOut(rules, { url, tabId, type });
  for (const url of ['http://nas/', 'http://nas.made-up.ts.net/', 'https://100.64.0.2/', 'http://10.20.1.1:81/', 'http://[fd7a:115c:a1e0::2]/', 'https://photos.someone-else.ts.net/']) {
    assert.deepEqual([out(url, 1), out(url, 2), out(url, 3), out(url, -1)], [false, false, true, true], url);
    for (const type of ['image', 'websocket', 'xmlhttprequest', 'sub_frame', 'other']) assert.equal(out(url.replace(/^http/, type === 'websocket' ? 'ws' : 'http'), 3, type), true, `${type} ${url}`);
  }
  assert.deepEqual([out('http://192.168.1.9/', 1), out('http://192.168.1.9/', 2)], [true, false]);
  // Not even where the network is allowed: nobody writes an address so.
  assert.equal(out('http://[::ffff:6440:2]/', 1), true);
  for (const url of ['https://example.com/', 'http://localhost:3000/', 'http://printer/', 'http://192.168.2.1/', 'https://blog.someone-else.ts.net/']) assert.equal(out(url, 3), false, url);
  set([{ addresses: network, bareNames: true, tabIds: [] }]);
  assert.equal(out('http://nas/', 1), true, 'nobody is allowed: no rule that would be about every tab');
});

test('the proxy script: the network to the relay, nothing else, and without a relay it fails', () => {
  const hosts = [...tailnetAddresses(tailnet), ...tailnet.devices.map(({ name }) => name)];
  const run = (port?: number) => {
    const { data, mandatory } = tailnetScript(hosts, port).pacScript;
    assert.equal(mandatory, true);
    // Chromium takes no other characters.
    assert.match(data, /^[\x00-\x7f]*$/);
    return new Function(`${data}; return FindProxyForURL`)() as (url: string, host: string) => string;
  };
  const there = run(5555);
  for (const host of ['nas', 'nas.made-up.ts.net', '100.64.0.2', 'fd7a:115c:a1e0::2', '[fd7a:115c:a1e0::2]', '10.20.0.1', 'relay.flecha.invalid']) assert.equal(there(`http://${host}/`, host), 'PROXY 127.0.0.1:5555', host);
  for (const host of ['example.com', 'nasty', '100.63.0.1', '192.168.1.1', '2001:db8::1', 'blog.someone-else.ts.net']) assert.equal(there(`http://${host}/`, host), 'DIRECT', host);
  // This script takes the place of the setting that keeps onion names from the DNS.
  for (const script of [there, run()]) for (const host of ['made-up.onion', 'www.made-up.ONION', 'made-up.onion.']) assert.equal(script(`http://${host}/`, host), 'PROXY 127.0.0.1:1', host);
  assert.equal(there('http://onion.example/', 'onion.example'), 'DIRECT');
  assert.throws(() => run()('http://nas/', 'nas'));
  assert.equal(run()('https://example.com/', 'example.com'), 'DIRECT');
});
