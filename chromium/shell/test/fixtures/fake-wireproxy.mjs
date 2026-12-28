#!/usr/bin/env node
// Stands in for `wireproxy -c file` in connection.test.ts: a SOCKS5 proxy at the address and
// with the login the file's [Socks5] section gives. Every name leads to this computer.
import fs from 'node:fs';
import net from 'node:net';

const file = fs.readFileSync(process.argv[3], 'utf8');
const get = (name) => new RegExp(`^${name} = (.+)$`, 'm').exec(file)[1];
if (!/^\[Interface\]\nPrivateKey = /.test(file)) process.exit(1);
net
  .createServer((client) => {
    client.on('error', () => client.destroy());
    client.once('data', () => {
      client.write(Buffer.from([5, 2]));
      client.once('data', (d) => {
        const user = d.subarray(2, 2 + d[1]).toString();
        const known = user === get('Username') && d.subarray(3 + d[1]).toString() === get('Password');
        client.write(Buffer.from([1, known ? 0 : 1]));
        client.once('data', (ask) => {
          const far = net.connect(ask.readUInt16BE(5 + ask[4]), '127.0.0.1', () => {
            client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
            client.pipe(far).pipe(client);
          });
          far.on('error', () => client.destroy());
        });
      });
    });
  })
  .listen(Number(get('BindAddress').split(':')[1]), '127.0.0.1');
