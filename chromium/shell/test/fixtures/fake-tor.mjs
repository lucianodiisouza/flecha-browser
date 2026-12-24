#!/usr/bin/env node
// Stands in for `tor` in connection.test.ts: takes its settings on stdin and answers SOCKS5 on
// the socket file they name, going through their Socks5Proxy when they have one. Each request
// is written to requests.log next to it: the login, then the destination.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const settings = fs.readFileSync(0, 'utf8');
const get = (name) => new RegExp(`^${name} (.+)$`, 'm').exec(settings)?.[1];
const socket = /unix:"([^"]+)"/.exec(get('SocksPort'))[1];
const log = path.join(path.dirname(socket), 'requests.log');
fs.rmSync(socket, { force: true });

const reader = (stream) => {
  let held = Buffer.alloc(0);
  const waiting = [];
  const serve = () => {
    while (waiting.length && held.length >= waiting[0].size) {
      const { size, resolve } = waiting.shift();
      resolve(held.subarray(0, size));
      held = held.subarray(size);
    }
  };
  const take = (data) => ((held = Buffer.concat([held, data])), serve());
  stream.on('data', take);
  return {
    read: (size) => new Promise((resolve) => (waiting.push({ size, resolve }), serve())),
    rest: () => (stream.off('data', take), held),
  };
};

/** Where it "exits": the names the test uses are all this computer. */
async function exit(port) {
  const upstream = get('Socks5Proxy');
  if (!upstream) return new Promise((resolve, reject) => { const far = net.connect(port, '127.0.0.1', () => resolve(far)).on('error', reject); });
  const [host, at] = upstream.split(':');
  const far = net.connect(Number(at), host);
  const { read, rest } = reader(far);
  const [user, pass] = [Buffer.from(get('Socks5ProxyUsername')), Buffer.from(get('Socks5ProxyPassword'))];
  far.write(Buffer.from([5, 1, 2]));
  await read(2);
  far.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
  if ((await read(2))[1]) throw new Error('refused');
  far.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, port >> 8, port & 255]));
  if ((await read(10))[1]) throw new Error('no way through');
  far.unshift(rest());
  return far;
}

net
  .createServer(async (client) => {
    client.on('error', () => client.destroy());
    const { read, rest } = reader(client);
    await read((await read(2))[1]);
    client.write(Buffer.from([5, 2]));
    const user = (await read((await read(2))[1])).toString();
    await read((await read(1))[0]);
    client.write(Buffer.from([1, 0]));
    const type = (await read(4))[3];
    const host = type === 1 ? [...(await read(4))].join('.') : (await read((await read(1))[0])).toString();
    const port = (await read(2)).readUInt16BE();
    fs.appendFileSync(log, `${user} ${host}:${port}\n`);
    if (host.startsWith('gone')) return client.end(Buffer.from([5, 0xf0, 0, 1, 0, 0, 0, 0, 0, 0]));
    try {
      const far = await exit(port);
      far.on('error', () => client.destroy());
      client.on('close', () => far.destroy());
      far.on('close', () => client.destroy());
      client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      client.unshift(rest());
      client.pipe(far).pipe(client);
    } catch {
      client.end(Buffer.from([5, 1, 0, 1, 0, 0, 0, 0, 0, 0]));
    }
  })
  .listen(socket, () => {
    console.log(`Dec 23 21:00:00.000 [notice] Opened Socks listener connection (ready) on ${socket}`);
    console.log('Dec 23 21:00:00.000 [notice] Bootstrapped 45% (requesting_descriptors): Asking for relay descriptors');
    console.log('Dec 23 21:00:00.000 [notice] Bootstrapped 100% (done): Done');
  });
