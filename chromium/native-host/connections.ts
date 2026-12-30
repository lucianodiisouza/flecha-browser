/**
 * The connections this Mac has (Wi-Fi, Ethernet, a phone by USB) and whether something stands
 * between them and the internet, read from macOS's own commands. For downloads that go through
 * several of them at once (fastDownload.ts).
 *
 * A VPN or a proxy is there for a reason, and a request bound to Wi-Fi goes around it. So
 * anything that isn't plainly this Mac's own hardware counts as one, and so does an answer
 * that can't be read.
 */
import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import ipaddr from 'ipaddr.js';
import type { NetworkConnection, NetworkState } from '../shared/fastDownloads';
import { appSupport } from './browserImport';

export interface Service {
  name: string;
  /** What the hardware is, which the person can't rename. */
  port: string;
  device: string;
}

export interface Interface {
  up: boolean;
  /** macOS says it costs money, or Low Data Mode is on. */
  expensive: boolean;
  addresses: string[];
}

export interface Route {
  family: 4 | 6;
  /** How many bits of the address it looks at: 0 is the default route. */
  bits: number;
  /** Only for what is bound to that interface: a second connection's default route, say. */
  scoped: boolean;
  multicast: boolean;
  device: string;
}

/** A connection, and what a request needs to go through it. */
export interface Connection extends NetworkConnection {
  device: string;
  /** Whether it has an address and a router for IPv4 and for IPv6. */
  v4: boolean;
  v6: boolean;
}

export interface Network extends NetworkState {
  connections: Connection[];
}

/** `networksetup -listnetworkserviceorder`: what System Settings lists. Apps' VPNs have no device, and services turned off have a star. */
export function parseServices(text: string): Service[] {
  return [...text.matchAll(/^\(\d+\) (.+)\n\(Hardware Port: (.+), Device: ([a-z]+\d+)\)$/gm)].map(([, name, port, device]) => ({ name, port, device }));
}

/** `ifconfig -v` */
export function parseInterfaces(text: string): Map<string, Interface> {
  const found = new Map<string, Interface>();
  for (const block of text.split(/^(?=[a-z]+\d+: flags=)/m)) {
    const device = /^([a-z]+\d+): /.exec(block)?.[1];
    if (!device) continue;
    found.set(device, {
      up: /^\s+status: active$/m.test(block),
      expensive: /\b(expensive|(ultra_)?constrained|type: cellular)\b/i.test(block),
      addresses: [...block.matchAll(/^\s+inet6? ([0-9a-f.:]+)/gm)].map((m) => m[1]),
    });
  }
  return found;
}

/** `netstat -rn` */
export function parseRoutes(text: string): Route[] {
  const routes: Route[] = [];
  let family: 4 | 6 = 4;
  for (const line of text.split('\n')) {
    if (/^Internet6?:/.test(line)) family = line.startsWith('Internet6') ? 6 : 4;
    const [destination, , flags, device] = line.trim().split(/\s+/);
    if (!device || !/^[a-z]+\d+$/.test(device)) continue;
    const [address, width] = destination.split('/');
    // "10" and "169.254" stand for 10.0.0.0/8 and 169.254.0.0/16.
    const bits = destination === 'default' ? 0 : width !== undefined ? Number(width) : family === 6 ? 128 : address.split('.').length * 8;
    routes.push({ family, bits, scoped: flags.includes('I'), multicast: flags.includes('m'), device });
  }
  return routes;
}

/**
 * Whether what goes out by default leaves through something else than this Mac's hardware.
 * VPNs take the default route, or cover it with a few wide ones (0/1 and 128/1). A VPN that is
 * on for its own network only (Tailscale) has a scoped default route, and isn't in the way.
 */
export function throughTunnel(routes: Route[], services: Service[]): boolean {
  const hardware = new Set(services.map((s) => s.device));
  const wide = routes.filter((r) => !r.scoped && !r.multicast && r.bits < 8);
  return !wide.some((r) => r.bits === 0) || wide.some((r) => !hardware.has(r.device));
}

/** `scutil --proxy`: a proxy, or a script or a search for one, on any connection. */
export const hasProxy = (text: string) => !text.trimStart().startsWith('<dictionary>') || /Enable\s*:\s*[^0\s]/.test(text);

/** Hardware that is surely not a phone; anything else could be one, under a name of its own ("Pixel 8"). */
const FIXED = /\b(wi-?fi|ethernet|e?lan|thunderbolt|gigabit|gbe)\b|10\/100/i;
const PHONE = /iphone|ipad|bluetooth|android|modem|wwan|cellular/i;

/** An address on the internet: not one of a home network, of this Mac, or of a VPN's own network. */
export const isPublic = (address: string) => ipaddr.isValid(address) && ipaddr.parse(address).range() === 'unicast';

export function connectionsFrom(services: Service[], interfaces: Map<string, Interface>, routes: Route[]): Connection[] {
  return services.map(({ name, port, device }) => {
    const { up, expensive, addresses } = interfaces.get(device) ?? { up: false, expensive: false, addresses: [] };
    const routed = (family: 4 | 6) => up && routes.some((r) => r.family === family && r.bits === 0 && r.device === device);
    const v4 = routed(4) && addresses.some((a) => net.isIPv4(a) && ipaddr.parse(a).range() !== 'linkLocal');
    const v6 = routed(6) && addresses.some((a) => net.isIPv6(a) && isPublic(a));
    const metered = expensive || PHONE.test(port) || !FIXED.test(port);
    // Wi-Fi from a phone's hotspot has a switch of its own: "on" was said of Wi-Fi at home.
    return { key: `${port} (${device})${metered ? ', metered' : ''}`, name, device, active: v4 || v6, metered, v4, v6 };
  });
}

const run = (command: string, ...args: string[]) =>
  new Promise<string>((resolve, reject) => execFile(command, args, { env: { LANG: 'C' }, timeout: 10_000, maxBuffer: 8 << 20 }, (err, out) => (err ? reject(err) : resolve(out))));

/** Rejects when macOS doesn't answer: nothing is known then, so nothing may be used. */
export async function readNetwork(): Promise<Network> {
  if (process.platform !== 'darwin') throw new Error('Only on macOS');
  const [order, ifconfig, netstat, proxy] = await Promise.all([
    run('/usr/sbin/networksetup', '-listnetworkserviceorder'),
    run('/sbin/ifconfig', '-v'),
    run('/usr/sbin/netstat', '-rn'),
    run('/usr/sbin/scutil', '--proxy'),
  ]);
  const services = parseServices(order);
  const routes = parseRoutes(netstat);
  const connections = connectionsFrom(services, parseInterfaces(ifconfig), routes);
  return { connections, inTheWay: hasProxy(proxy) ? 'proxy' : throughTunnel(routes, services) ? 'vpn' : undefined };
}

/** Whether Chromium's "Local State" leaves names to the Mac's own DNS, or to a secure one that is the same company's. In doubt: no. */
export function usesOwnDns(localState: string): boolean {
  try {
    return (JSON.parse(localState).dns_over_https?.mode ?? 'automatic') !== 'secure';
  } catch {
    return false;
  }
}

/** A server's addresses, by the Mac's DNS; none when Chromium was told to ask only a secure DNS, since this can't. */
export async function lookUp(host: string): Promise<string[]> {
  try {
    const flecha = await run('/bin/ps', '-ww', '-o', 'command=', '-p', String(process.ppid));
    const profile = / --user-data-dir=(.+?)(?= --|\n|$)/.exec(flecha)?.[1] ?? appSupport('Flecha Browser');
    if (!usesOwnDns(await fs.promises.readFile(path.join(profile, 'Local State'), 'utf8'))) return [];
    return (await dns.lookup(host, { all: true })).map((a) => a.address);
  } catch {
    return [];
  }
}

/** Whether Chromium would reach this address through one of these connections, and not a VPN that takes only some addresses. */
export async function goesDirect(address: string, connections: Connection[]): Promise<boolean> {
  const answer = await run('/sbin/route', '-n', 'get', net.isIPv6(address) ? '-inet6' : '-inet', address);
  const device = /^\s*interface: (\S+)$/m.exec(answer)?.[1];
  return connections.some((c) => c.device === device);
}
