/**
 * A WireGuard VPN for Flecha alone, through `wireproxy` when it is on this computer: it speaks
 * WireGuard itself, with no administrator rights and no change to macOS's network, and offers
 * what is behind it as a SOCKS5 proxy on 127.0.0.1, with a login made up here.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Login } from './socks';

const PLACES = process.platform === 'darwin' ? ['/opt/homebrew/bin/wireproxy', '/usr/local/bin/wireproxy', path.join(process.env.HOME ?? '', 'go/bin/wireproxy')] : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, 'wireproxy'));

export function findWireproxy(): string | undefined {
  return PLACES.find((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

const KEEP: Record<string, RegExp> = {
  interface: /^(PrivateKey|Address|DNS|MTU|ListenPort)$/i,
  peer: /^(PublicKey|PresharedKey|Endpoint|AllowedIPs|PersistentKeepalive)$/i,
};

/**
 * What wireproxy needs of a WireGuard file. The rest goes: commands a wg-quick file can run,
 * and wireproxy's own sections, which could open other ports. Throws, in words for the user,
 * when the file can't do.
 */
export function wireguardConfig(file: string): string {
  const out: string[] = [];
  const has = new Set<string>();
  let section = '';
  for (const raw of file.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim();
    const title = /^\[(\w+)\]$/.exec(line)?.[1].toLowerCase();
    if (title) {
      section = title;
      if (KEEP[section]) out.push(section === 'peer' ? '[Peer]' : '[Interface]');
      continue;
    }
    const pair = /^(\w+)\s*=\s*(.+)$/.exec(line);
    if (!pair || !KEEP[section]?.test(pair[1])) continue;
    has.add(`${section}.${pair[1].toLowerCase()}`);
    out.push(`${pair[1]} = ${pair[2]}`);
  }
  if (!has.has('interface.privatekey') || !has.has('peer.publickey') || !has.has('peer.endpoint')) throw new Error('This isn’t a WireGuard configuration file');
  // Without one, wireproxy asks this computer's DNS, which would tell it every site you open.
  if (!has.has('interface.dns')) throw new Error('This WireGuard file has no DNS line, so names would be looked up outside the VPN');
  return out.join('\n');
}

/** What startWireproxy names its files, and nothing else is named. */
const CONFIG = /^wireguard-[0-9a-f]{16}\.conf$/;

/** Files with a VPN's private key, left by a host that was killed while wireproxy was starting. */
export function clearConfigs(dir: string) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (!CONFIG.test(name)) continue;
    const file = path.join(dir, name);
    // Another Flecha's may be starting now, which takes 10 seconds at most.
    if (Date.now() - (fs.lstatSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 60_000) fs.rmSync(file, { force: true });
  }
}

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer().on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => (socket.destroy(), resolve(true)));
    socket.on('error', () => resolve(false));
  });

export interface Tunnel {
  port: number;
  login: Login;
  stop(): void;
}

/** Runs wireproxy on a WireGuard file's text; resolves once it takes connections. */
export async function startWireproxy(text: string, dir: string, stopped: (why: string) => void, find = findWireproxy): Promise<Tunnel> {
  const program = find();
  if (!program) throw new Error('WireGuard needs wireproxy, which isn’t on this computer. Install it from github.com/windtf/wireproxy');
  const config = wireguardConfig(text);
  const port = await freePort();
  const login = { username: 'flecha', password: randomBytes(24).toString('hex') };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // It holds the VPN's private key, so only for as long as wireproxy takes to read it.
  const file = path.join(dir, `wireguard-${randomBytes(8).toString('hex')}.conf`);
  fs.writeFileSync(file, `${config}\n[Socks5]\nBindAddress = 127.0.0.1:${port}\nUsername = ${login.username}\nPassword = ${login.password}\n`, { mode: 0o600 });
  // wireproxy doesn't stop with whoever started it, even killed outright: a shell between the
  // two does it when this process's end of the pipe closes.
  const child: ChildProcess =
    process.platform === 'win32'
      ? spawn(program, ['-c', file], { stdio: ['pipe', 'ignore', 'ignore'] })
      : spawn('/bin/sh', ['-c', 'exec 3<&0; "$0" -c "$1" & pid=$!; (read _ <&3; kill $pid) & wait $pid', program, file], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin!.on('error', () => undefined);
  let over = false;
  const end = (why: string) => {
    child.stdin!.end();
    if (over) return;
    over = true;
    stopped(why);
  };
  child.on('error', (err) => end(`wireproxy couldn’t start: ${err.message}`));
  child.on('exit', () => end('wireproxy stopped'));
  const stop = () => {
    over = true;
    child.stdin!.end();
    if (process.platform === 'win32') child.kill();
  };
  try {
    for (const deadline = Date.now() + 10_000; ; ) {
      if (over) throw new Error('wireproxy stopped: it may not accept this WireGuard file');
      if (await listening(port)) return { port, login, stop };
      if (Date.now() > deadline) throw new Error('wireproxy didn’t start');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (err) {
    stop();
    throw err;
  } finally {
    fs.rmSync(file, { force: true });
  }
}
