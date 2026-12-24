/**
 * The two ways a proxy is asked for a connection, spoken over any open stream so they can be
 * chained: SOCKS5 (RFC 1928, with the RFC 1929 login Chromium doesn't do) and HTTP CONNECT.
 * The destination always goes as a name, for the far end to look up: nothing here asks the
 * DNS. And the small SOCKS5 server Tor is given when it has to go through a proxy itself.
 */
import net from 'node:net';
import type { Duplex } from 'node:stream';

export interface Target {
  host: string;
  port: number;
}

export interface Login {
  username: string;
  password: string;
}

/** The proxy itself is at fault (it isn't there, it refused the login), not the site behind it. */
export class ProxyError extends Error {}

/** The next `size` bytes of a stream, leaving what follows in it. */
export function readExactly(stream: Duplex, size: number): Promise<Buffer> {
  // read(0) never answers.
  if (!size) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve, reject) => {
    const done = (err: Error | undefined, data?: Buffer) => {
      stream.off('readable', read);
      stream.off('end', ended);
      stream.off('close', ended);
      stream.off('error', failed);
      if (err) reject(err);
      else resolve(data!);
    };
    const read = () => {
      const data = stream.read(size) as Buffer | null;
      // At the end of the stream read() gives what is left, which is too little.
      if (data) done(data.length === size ? undefined : new ProxyError('The proxy hung up'), data);
    };
    const ended = () => done(new ProxyError('The proxy hung up'));
    const failed = (err: Error) => done(new ProxyError(err.message));
    if (stream.destroyed || stream.readableEnded) return ended();
    stream.on('readable', read);
    stream.on('end', ended);
    stream.on('close', ended);
    stream.on('error', failed);
    read();
  });
}

function address({ host, port }: Target): Buffer {
  const end = Buffer.from([port >> 8, port & 255]);
  const name = host.replace(/^\[(.*)\]$/, '$1');
  if (net.isIPv4(name)) return Buffer.concat([Buffer.from([1, ...name.split('.').map(Number)]), end]);
  if (net.isIPv6(name)) return Buffer.concat([Buffer.from([4]), ipv6(name), end]);
  const bytes = Buffer.from(name, 'latin1');
  if (!bytes.length || bytes.length > 255) throw new Error('Not a host name');
  return Buffer.concat([Buffer.from([3, bytes.length]), bytes, end]);
}

function ipv6(text: string): Buffer {
  // URL writes any IPv6 address, "::ffff:1.2.3.4" included, in one form of hex groups.
  const [head, tail] = new URL(`http://[${text.split('%')[0]}]`).hostname.slice(1, -1).split('::');
  const groups = (part: string | undefined) => (part ? part.split(':').map((group) => parseInt(group, 16)) : []);
  const [start, end] = [groups(head), groups(tail)];
  const all = tail === undefined ? start : [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end];
  return Buffer.from(all.flatMap((group) => [group >> 8, group & 255]));
}

/** What went wrong at the far end, by SOCKS5 reply code; from 0xf0, Tor's own about onion sites (ExtendedErrors). */
const REPLIES: Record<number, string> = {
  1: 'The connection couldn’t be made',
  2: 'The proxy doesn’t allow this connection',
  3: 'The site’s network can’t be reached',
  4: 'The site can’t be found',
  5: 'The site refused the connection',
  6: 'The site took too long to answer',
  0xf0: 'This onion site can’t be found. It may be offline or gone',
  0xf1: 'This onion site’s details can’t be read',
  0xf2: 'This onion site isn’t answering',
  0xf3: 'This onion site isn’t answering',
  0xf4: 'This onion site is private and asks for a key',
  0xf5: 'This onion site refused the key',
  0xf6: 'This isn’t a valid onion address',
  0xf7: 'This onion site took too long to answer',
};

export const canLogin = ({ username, password }: Login) => [username, password].every((part) => Buffer.byteLength(part) > 0 && Buffer.byteLength(part) <= 255);

/** Greets a SOCKS5 proxy and logs in to it. */
export async function socksGreet(stream: Duplex, login?: Login) {
  if (login && !canLogin(login)) throw new ProxyError('SOCKS5 needs both a username and a password, 255 characters at most');
  stream.write(Buffer.from(login ? [5, 2, 0, 2] : [5, 1, 0]));
  const [version, method] = await readExactly(stream, 2);
  if (version !== 5) throw new ProxyError('This isn’t a SOCKS5 proxy');
  if (method === 0) return;
  if (method !== 2 || !login) throw new ProxyError('The proxy asks for a username and password');
  const [user, pass] = [Buffer.from(login.username), Buffer.from(login.password)];
  stream.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
  const [, refused] = await readExactly(stream, 2);
  if (refused) throw new ProxyError('The proxy refused the username or password');
}

/** Has a SOCKS5 proxy connect to `target`; afterwards the stream is the connection. */
export async function socksConnect(stream: Duplex, target: Target, login?: Login) {
  await socksGreet(stream, login);
  stream.write(Buffer.concat([Buffer.from([5, 1, 0]), address(target)]));
  const [, reply, , type] = await readExactly(stream, 4).catch(() => {
    // It took the login: it is this site it doesn't want.
    throw new Error('The proxy hung up on this site');
  });
  if (reply) throw new Error(REPLIES[reply] ?? REPLIES[1]);
  // The address it connected from, which nobody needs, is still to be read.
  const length = type === 1 ? 4 : type === 4 ? 16 : (await readExactly(stream, 1))[0];
  await readExactly(stream, length + 2);
}

/** The same of an HTTP proxy. */
export async function httpConnect(stream: Duplex, target: Target, login?: Login) {
  const host = `${net.isIPv6(target.host) ? `[${target.host}]` : target.host}:${target.port}`;
  if (/[\s\r\n]/.test(host)) throw new Error('Not a host name');
  const auth = login ? `Proxy-Authorization: Basic ${Buffer.from(`${login.username}:${login.password}`).toString('base64')}\r\n` : '';
  stream.write(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n${auth}\r\n`);
  // Byte by byte up to the blank line: what follows is the site's.
  let head = '';
  while (!head.endsWith('\r\n\r\n')) {
    if (head.length > 16_384) throw new ProxyError('This isn’t an HTTP proxy');
    head += (await readExactly(stream, 1)).toString('latin1');
  }
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1]);
  if (!status) throw new ProxyError('This isn’t an HTTP proxy');
  if (status === 407) throw new ProxyError(login ? 'The proxy refused the username or password' : 'The proxy asks for a username and password');
  if (status < 200 || status > 299) throw new Error(status === 403 ? REPLIES[2] : `The proxy couldn’t reach the site (${status})`);
}

/**
 * A SOCKS5 server on 127.0.0.1 for Tor alone, which logs in to it: what `connect` opens is
 * where its connections go. Resolves with its port.
 */
export function socksDoor(login: Login, connect: (target: Target) => Promise<Duplex>): Promise<{ port: number; close(): void }> {
  const open = new Set<net.Socket>();
  const server = net.createServer((client) => {
    open.add(client);
    client.on('close', () => open.delete(client));
    client.on('error', () => client.destroy());
    void serve(client).catch(() => client.destroy());
  });
  async function serve(client: net.Socket) {
    const [version, count] = await readExactly(client, 2);
    const methods = await readExactly(client, count);
    if (version !== 5 || !methods.includes(2)) return void client.end(Buffer.from([5, 0xff]));
    client.write(Buffer.from([5, 2]));
    const [, userLength] = await readExactly(client, 2);
    const username = (await readExactly(client, userLength)).toString();
    const [passLength] = await readExactly(client, 1);
    const password = (await readExactly(client, passLength)).toString();
    const known = username === login.username && password === login.password;
    client.write(Buffer.from([1, known ? 0 : 1]));
    if (!known) return void client.end();
    const [, command, , type] = await readExactly(client, 4);
    const answer = (code: number) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
    let host: string;
    if (type === 1) host = [...(await readExactly(client, 4))].join('.');
    else if (type === 4) host = (await readExactly(client, 16)).toString('hex').match(/.{4}/g)!.join(':');
    else host = (await readExactly(client, (await readExactly(client, 1))[0])).toString('latin1');
    const port = (await readExactly(client, 2)).readUInt16BE();
    if (command !== 1) return void client.end(answer(7));
    let far: Duplex;
    try {
      far = await connect({ host, port });
    } catch {
      return void client.end(answer(5));
    }
    client.write(answer(0));
    join(client, far);
  }
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as net.AddressInfo).port,
        close: () => {
          server.close();
          for (const client of open) client.destroy();
        },
      }),
    );
  });
}

/** Ties two streams together: each gets all the other sends, and neither outlives the other. */
export function join(a: Duplex, b: Duplex) {
  for (const [from, to] of [[a, b], [b, a]]) {
    from.on('error', () => to.destroy());
    // Ended in good order, what it sent last may still be on its way out.
    from.on('close', () => (to.writableEnded && !to.writableFinished ? to.once('finish', () => to.destroy()) : to.destroy()));
    from.pipe(to);
  }
}
