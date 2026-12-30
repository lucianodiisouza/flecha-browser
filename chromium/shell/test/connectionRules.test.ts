/** Which way pages go, as Chromium is told it. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import {
  cleanConnection, DEFAULT_CONNECTION, HOLD, hopsFor, isLoopback, isOnion, isOnionNowhere, needsRelay, ONION_NOWHERE, planFor, proxyConfig, routeName, routeState, siteOf, whoSees,
  type ConnectionSettings, type ConnectionStatus, type ProxyConfig,
} from '../../shared/connection.ts';

const vpn = { id: 'vpn', name: 'VPN', kind: 'socks5' as const, host: 'vpn.example', port: 1080 };
const settings = (patch: Partial<ConnectionSettings> = {}) => cleanConnection({ ...DEFAULT_CONNECTION, proxies: [vpn], ...patch });
const up = (patch: Partial<ConnectionStatus> = {}): ConnectionStatus => ({ relay: { port: 5555, password: 'x' }, tor: { state: 'on', progress: 100 }, problems: {}, ...patch });
/** What Chromium does with a config for a host: a proxy, "DIRECT", or an error for the page. */
function route(config: ProxyConfig | undefined, host: string): string {
  if (!config) return 'SYSTEM';
  if (config.mode === 'fixed_servers' && config.rules.bypassList?.some((pattern) => (pattern === '::/0' ? host.startsWith('[') : new RegExp(`^${pattern.replaceAll('.', '\\.').replace('*', '.*')}$`).test(host)))) return 'DIRECT';
  if (config.mode === 'fixed_servers') return `PROXY ${config.rules.singleProxy.host}:${config.rules.singleProxy.port}`;
  assert.equal(config.pacScript.mandatory, true);
  try {
    // As Chromium runs it: with no way to look names up, so the script can't.
    return vm.runInNewContext(`${config.pacScript.data}; FindProxyForURL('https://${host}/', '${host}')`) as string;
  } catch {
    return 'FAILS';
  }
}

test('what goes through what', () => {
  assert.deepEqual(hopsFor('direct', settings()), []);
  assert.deepEqual(hopsFor('tor', settings()), ['tor']);
  assert.deepEqual(hopsFor('vpn', settings()), ['vpn']);
  assert.deepEqual(hopsFor('tor', settings({ torThrough: 'vpn' })), ['vpn', 'tor']);
  assert.deepEqual(hopsFor('vpn', settings({ proxies: [{ ...vpn, overTor: true }] })), ['tor', 'vpn']);
  // Tor through a proxy that waits for Tor: the proxy goes first.
  assert.deepEqual(hopsFor('vpn', settings({ torThrough: 'vpn', proxies: [{ ...vpn, overTor: true }] })), ['vpn']);
});

test('chosen but not there: every page fails, never direct', () => {
  for (const status of [undefined, up({ relay: undefined })]) {
    for (const choice of ['tor', 'vpn', 'gone']) assert.equal(route(proxyConfig(hopsFor(choice, settings()), status), 'example.com'), 'FAILS', choice);
  }
  assert.equal(route(HOLD, 'example.com'), 'FAILS');
  // With the relay up, it is the relay that refuses while Tor or the proxy is down.
  assert.equal(route(proxyConfig(['tor'], up({ tor: { state: 'failed', progress: 0 } })), 'example.com'), 'PROXY 127.0.0.1:5555');
});

test('direct leaves Chromium’s settings alone, with Tor running for a private window too', () => {
  assert.equal(proxyConfig([], undefined), undefined);
  assert.equal(proxyConfig([], up()), undefined);
});

test('in direct windows only onion sites go to the proxy that isn’t there', () => {
  for (const host of ['secret.onion', 'www.secret.onion', 'secret.onion.', 'a-b.onion', '7.onion', 'x.y.z.onion.']) assert.equal(route(ONION_NOWHERE, host), 'PROXY 127.0.0.1:1', host);
  const others = ['example.com', 'example.com.', 'onion.com', 'secret.onion.com', 'secret-onion', 'secretonion', 'my_onion', 'x.nion', 'x.union', 'x.opinion', 'x.ion', 'x.on', 'x.xn--p1ai', 'on', 'on.', 'n', 'ion', 'nion', 'nas', 'nas.local', '192.0.2.10', '[2001:db8::1]'];
  for (const host of others) assert.equal(route(ONION_NOWHERE, host), 'DIRECT', host);
  assert.deepEqual([ONION_NOWHERE, HOLD, proxyConfig(['tor'], up()), { mode: 'system' }, undefined].map((config) => isOnionNowhere(config as ProxyConfig)), [true, false, false, false, false]);
});

test('the native host runs only when something needs it', () => {
  assert.equal(needsRelay(planFor(settings())), false);
  assert.equal(needsRelay(planFor(settings({ normal: 'vpn' }))), true);
  assert.deepEqual(planFor(settings({ proxies: [{ ...vpn, overTor: true }], normal: 'vpn' })).routes.normal, ['tor', 'vpn']);
  assert.deepEqual(planFor(settings({ normal: 'vpn' })).routes, { normal: ['vpn'], tor: ['tor'] });
});

test('how a route is doing', () => {
  const { proxies } = settings();
  assert.equal(routeState([], undefined, proxies).state, 'ready');
  assert.equal(routeState(['vpn'], undefined, proxies).state, 'starting');
  assert.equal(routeState(['vpn'], up(), proxies).state, 'ready');
  assert.deepEqual(routeState(['vpn'], up({ problems: { vpn: 'no' } }), proxies), { state: 'down', message: 'no' });
  assert.equal(routeState(['gone'], up(), proxies).state, 'down');
  assert.equal(routeState(['tor'], up({ tor: { state: 'starting', progress: 45 } }), proxies).progress, 45);
  assert.equal(routeState(['tor'], up({ tor: { state: 'missing', progress: 0, message: 'none' } }), proxies).state, 'down');
});

test('settings are put right without ever turning into direct', () => {
  assert.deepEqual(cleanConnection(undefined), cleanConnection(DEFAULT_CONNECTION));
  // A proxy that can't be read is dropped, and the windows that used it hold their pages.
  const broken = cleanConnection({ normal: 'vpn', torThrough: 'vpn', proxies: [{ ...vpn, port: 0 }] });
  assert.deepEqual([broken.normal, broken.torThrough, broken.proxies], ['vpn', 'vpn', []]);
  assert.equal(route(proxyConfig(hopsFor(broken.normal, broken), up({ relay: undefined })), 'example.com'), 'FAILS');
  // "Nothing before Tor" comes as an empty choice.
  assert.equal(settings({ torThrough: '' }).torThrough, undefined);
  assert.equal(cleanConnection({ proxies: [{ ...vpn, id: 'tor' }] }).proxies.length, 0);
  assert.equal(cleanConnection({ proxies: [{ ...vpn, host: 'a b' }] }).proxies.length, 0);
  assert.equal(cleanConnection({ proxies: [{ id: 'w', name: '', kind: 'wireguard', host: '', port: 0, overTor: true }] }).proxies[0].overTor, false);
});

test('addresses', () => {
  for (const url of ['http://abc.onion/', 'https://www.abc.onion:8080/x', 'http://ABC.ONION']) assert.equal(isOnion(url), true, url);
  for (const url of ['https://onion.com/', 'https://a.com/x.onion', 'about:blank', '', undefined]) assert.equal(isOnion(url), false, String(url));
  for (const url of ['http://localhost:3000', 'http://app.localhost', 'http://127.0.0.1', 'http://[::1]:1/']) assert.equal(isLoopback(url), true, url);
  for (const url of ['http://localhost.com', 'http://10.0.0.1', 'https://127.0.0.1.example']) assert.equal(isLoopback(url), false, url);
  assert.deepEqual(['www.bbc.co.uk', 'a.b.example.com', 'example.com', 'x.y.onion', '10.1.2.3', '[::1]', 'localhost'].map(siteOf), ['bbc.co.uk', 'example.com', 'example.com', 'y.onion', '10.1.2.3', '[::1]', 'localhost']);
});

test('who sees what, in words', () => {
  const s = settings({ proxies: [vpn, { ...vpn, id: 'wg', name: 'Home', kind: 'wireguard' }] });
  assert.match(whoSees([], s).join(' '), /Sites see your address/);
  assert.match(whoSees(['tor'], s).join(' '), /a Tor relay.*not which sites/);
  assert.match(whoSees(['vpn'], s).join(' '), /isn’t encrypted/);
  assert.doesNotMatch(whoSees(['wg'], s).join(' '), /isn’t encrypted/);
  assert.match(whoSees(['wg', 'tor'], s).join(' '), /sees only that you connect to Home/);
  assert.match(whoSees(['tor', 'vpn'], s).join(' '), /tied to that account.*last Tor relay.*can read your username and password/);
  const https = settings({ proxies: [{ ...vpn, kind: 'https', overTor: true }] });
  assert.doesNotMatch(whoSees(['tor', 'vpn'], https).join(' '), /can read your/);
  assert.equal(routeName(['vpn', 'tor'], s), 'VPN, then Tor');
});
