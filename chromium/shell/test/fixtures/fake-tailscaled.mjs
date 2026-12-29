#!/usr/bin/env node
// Stands in for `tailscaled --tun=userspace-networking …` in tailscaleHost.test.ts, written from
// its documentation (tailscale.com/kb/1112, tailscale.com/kb/1278): the same options, and a SOCKS5
// proxy without a login, behind which every address is this computer. fake-tailscale.mjs talks to
// it over --socket, in a way of their own.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const options = Object.fromEntries(process.argv.slice(2).map((arg) => /^--([\w-]+)=(.*)$/.exec(arg)?.slice(1) ?? [arg, '']));
if (options.tun !== 'userspace-networking' || !options.statedir || !options.socket || !options['socks5-server']) process.exit(2);
const state = path.join(options.statedir, 'tailscaled.state');
const asked = path.join(options.statedir, 'asked');
fs.writeFileSync(path.join(options.statedir, 'pid'), String(process.pid));
let url = '';

function answer(command) {
  // Someone signed in on the page: a file, here.
  if (url && fs.existsSync(path.join(options.statedir, 'signed-in'))) fs.writeFileSync(state, 'key'), (url = '');
  const known = fs.existsSync(state);
  if (command === 'up') {
    if (!known) url = 'https://login.example/a/made-up';
    return known ? 'Running' : url;
  }
  if (command === 'set') return fs.writeFileSync(path.join(options.statedir, 'shielded'), ''), '';
  if (command === 'logout') return fs.rmSync(state, { force: true }), (url = ''), 'bye';
  if (!known) return JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: url, Peer: null, CurrentTailnet: null, Self: { DNSName: '', TailscaleIPs: null } });
  const device = (name, ip) => ({ DNSName: `${name}.made-up.ts.net.`, TailscaleIPs: [ip], AllowedIPs: [`${ip}/32`], Online: true });
  return JSON.stringify({
    BackendState: 'Running',
    AuthURL: '',
    MagicDNSSuffix: 'made-up.ts.net',
    CurrentTailnet: { Name: 'someone@example.com', MagicDNSSuffix: 'made-up.ts.net', MagicDNSEnabled: true },
    Self: device('flecha', '100.64.0.50'),
    Peer: { 'nodekey:01': device('nas', '100.64.0.2'), 'nodekey:02': { ...device('router', '100.64.0.3'), PrimaryRoutes: ['10.20.0.0/16'] } },
  });
}

fs.rmSync(options.socket, { force: true });
net
  .createServer((client) => {
    client.on('error', () => client.destroy());
    client.on('data', (data) => client.end(answer(data.toString())));
  })
  .listen(options.socket);

const [host, port] = options['socks5-server'].split(':');
net
  .createServer((client) => {
    client.on('error', () => client.destroy());
    client.once('data', () => {
      client.write(Buffer.from([5, 0]));
      client.once('data', (ask) => {
        const named = ask[3] === 3;
        const size = named ? 1 + ask[4] : ask[3] === 4 ? 16 : 4;
        const to = named ? ask.subarray(5, 4 + size).toString() : ask[3] === 4 ? ask.subarray(4, 20).toString('hex') : [...ask.subarray(4, 8)].join('.');
        const at = ask.readUInt16BE(4 + size);
        fs.appendFileSync(asked, `${to}:${at}\n`);
        // Port 80 of a device: the page server this was told of.
        const far = net.connect(at === 80 ? Number(process.env.FAKE_TAILNET_WEB ?? 80) : at, '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          client.pipe(far).pipe(client);
        });
        far.on('error', () => client.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0])));
        client.on('close', () => far.destroy());
      });
    });
  })
  .listen(Number(port), host);
