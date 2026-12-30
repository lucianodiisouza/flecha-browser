/** The table of VPN providers, and what the form makes of it. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanProxy } from '../../shared/connection.ts';
import { hasPrivateKey, providerOf, providerProxy, serverName, VPN_PROVIDERS } from '../../shared/vpnProviders.ts';

const all = VPN_PROVIDERS.flatMap((provider) => provider.ways.map((way) => ({ provider, way })));
const servers = all.flatMap(({ provider, way }) => (way.servers ?? []).map((server) => ({ provider, way, server })));
const unique = (list: string[]) => assert.deepEqual(list, [...new Set(list)]);

test('each provider is there once, with something to use', () => {
  unique(VPN_PROVIDERS.map(({ id }) => id));
  unique(VPN_PROVIDERS.map(({ name }) => name));
  for (const { id, name, about, ways } of VPN_PROVIDERS) {
    assert.match(id, /^[a-z]+$/);
    assert.ok(name && about && ways.length, id);
    unique(ways.map(({ kind }) => kind));
  }
});

test('pages are https ones on the provider’s own site', () => {
  const sites: Record<string, string> = {
    nordvpn: 'nordaccount.com', protonvpn: 'protonvpn.com', mullvad: 'mullvad.net', surfshark: 'surfshark.com',
    pia: 'privateinternetaccess.com', ivpn: 'ivpn.net', windscribe: 'windscribe.com',
  };
  for (const { provider, way } of all) {
    const { protocol, hostname, username, port } = new URL(way.page);
    assert.equal(protocol, 'https:');
    assert.equal(username + port, '');
    assert.equal(hostname.split('.').slice(-2).join('.'), sites[provider.id]);
    assert.ok(way.steps, provider.id);
  }
});

test('proxies have servers and a port, WireGuard files bring their own', () => {
  for (const { provider, way } of all) {
    if (way.kind === 'wireguard') assert.deepEqual([way.servers, way.port], [undefined, undefined], provider.id);
    else {
      assert.ok(way.servers?.length, provider.id);
      assert.ok(Number.isInteger(way.port) && way.port! > 0 && way.port! < 65536, provider.id);
    }
  }
  unique(servers.map(({ server }) => server.host));
  for (const { server } of servers) assert.match(server.host, /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/);
});

test('every server makes a proxy that can be saved as it is, and is found again for its form', () => {
  unique(servers.map(({ provider, way, server }) => serverName(provider, way, server)));
  for (const { provider, way, server } of servers) {
    const made = { ...providerProxy(provider, way, server, 'me'), id: 'a', hasSecret: true };
    const saved = cleanProxy(made);
    assert.deepEqual(saved, { ...made, overTor: false });
    assert.deepEqual(providerOf(saved!), { provider, way, server });
    // Renamed or changed by hand, it is edited by hand.
    assert.equal(providerOf({ ...saved!, name: 'Work' }), undefined);
    assert.equal(providerOf({ ...saved!, port: 1081 }), undefined);
    assert.equal(providerOf({ ...saved!, kind: 'http' }), undefined);
  }
});

test('a WireGuard file without its own key is told apart', () => {
  const key = `${'aB3+/'.repeat(8)}xyz=`;
  const file = (line: string) => `[Interface]\n${line}\nDNS = 10.0.0.1\n[Peer]\nPublicKey = ${key}\n`;
  for (const line of [`PrivateKey = ${key}`, `privatekey=${key}  # mine`, `PrivateKey = ${key}\r`]) assert.ok(hasPrivateKey(file(line)), line);
  for (const line of ['', 'PrivateKey =', 'PrivateKey = <your private key>', `# PrivateKey = ${key}`, `PublicKey = ${key}`]) assert.ok(!hasPrivateKey(file(line)), line);
});
