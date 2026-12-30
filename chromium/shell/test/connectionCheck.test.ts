/** What Check My Connection makes of its answers. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressVerdict, candidateAddress, isPublicAddress, webrtcVerdict } from '../lib/connectionCheck.ts';

test('what the connection check makes of its answers', () => {
  const tor = { tor: true, relayed: true, name: 'Tor' };
  const vpn = { tor: false, relayed: true, name: 'VPN' };
  const direct = { tor: false, relayed: false, name: 'Direct' };
  assert.equal(addressVerdict({ ip: '1.2.3.4', tor: true }, tor).good, true);
  assert.equal(addressVerdict({ ip: '1.2.3.4', tor: false }, tor).good, false);
  assert.equal(addressVerdict({ ip: '1.2.3.4', tor: false }, vpn).good, undefined);
  assert.match(addressVerdict({ ip: '1.2.3.4', tor: false }, direct).detail, /your address/);
  assert.equal(addressVerdict(undefined, tor).good, undefined);

  assert.equal(candidateAddress('candidate:1 1 udp 2113 1234-ab.local 5000 typ host'), undefined);
  assert.equal(candidateAddress('candidate:2 1 udp 1677 203.0.113.9 5000 typ srflx raddr 0.0.0.0 rport 0'), '203.0.113.9');
  for (const home of ['192.168.1.2', '10.0.0.1', '172.20.1.1', '100.100.1.1', '127.0.0.1', '169.254.1.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1']) assert.equal(isPublicAddress(home), false, home);
  for (const open of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1']) assert.equal(isPublicAddress(open), true, open);

  assert.equal(webrtcVerdict(undefined, undefined, true).good, undefined, 'not tried isn’t safe');
  assert.equal(webrtcVerdict([], '1.2.3.4', true).good, true);
  assert.equal(webrtcVerdict(['192.168.1.2'], '1.2.3.4', true).good, true);
  assert.equal(webrtcVerdict(['203.0.113.9'], '1.2.3.4', true).good, false);
  assert.equal(webrtcVerdict(['203.0.113.9'], undefined, true).good, false, 'an address nobody can vouch for');
  assert.equal(webrtcVerdict(['203.0.113.9'], '203.0.113.9', false).good, undefined);
});
