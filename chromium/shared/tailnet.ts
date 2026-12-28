/**
 * What belongs to the person's Tailscale network, and what Tailscale says about it: read here,
 * without a browser or Node, for the shell (which keeps it to some Spaces and tabs) and the
 * native host (which asks Tailscale, and opens connections to it).
 *
 * An address is a range (`192.168.1.0/24`), a single IP address, or a name, which stands for
 * the names under it too. Anything unsure counts as the network's: it is then refused where it
 * isn't allowed, rather than opened.
 */
import ipaddr from 'ipaddr.js';

export interface Device {
  /** What it is called in its network: `nas`. */
  name: string;
  /** Its whole name: `nas.example.ts.net`. */
  host: string;
  addresses: string[];
  online: boolean;
}

export interface Tailnet {
  /** What its devices' names end with (MagicDNS). */
  suffix: string;
  /** Whether names lead to the devices; if not, only their addresses do. */
  names: boolean;
  devices: Device[];
  /** Networks behind its routers. */
  subnets: string[];
  /** Other names it gives out, with where they lead. */
  records: Array<{ host: string; address: string }>;
}

/** `mac`: the Tailscale this computer already runs. `own`: one that Flecha runs, for itself alone. */
export type TailscaleWay = 'mac' | 'own';

export interface TailscaleStatus {
  state: 'on' | 'starting' | 'signin' | 'off' | 'missing' | 'failed';
  message?: string;
  tailnet?: Tailnet;
}

/** What the shell asks of the native host. */
export interface TailscalePlan {
  way: TailscaleWay;
  /** Added by hand, in any Space: things on this computer's own network. */
  addresses: string[];
  /** An allowed Space or tab is open. */
  wanted: boolean;
  /** It gets there through the relay. */
  relay: boolean;
}

/** Tailscale's own ranges, the same in every network (tailscale.com/kb/1015, tailscale.com/kb/1033). */
export const RANGES = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'];
/** Every network's names end with it, until ours is known. */
const ANY_SUFFIX = 'ts.net';
/** More subnets than this, and all private addresses count as the network's: Chromium takes a limited number of rules. */
const MAX_SUBNETS = 200;
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'];

type Ip = ipaddr.IPv4 | ipaddr.IPv6;
/** As Chromium writes it in an address: an IPv6 one shortened in the one way there is. */
const written = (ip: Ip) => (ip.kind() === 'ipv6' ? new URL(`http://[${ip}]/`).hostname.slice(1, -1) : ip.toString());

/** A host as addresses are compared: `[FD7A::1]` → `fd7a::1`, `NAS.` → `nas`. */
export const plainHost = (host: string) => host.toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');

/** An IP address, an IPv4 one inside IPv6 included (`::ffff:100.64.0.1`): it leads to the same place. */
function ipOf(host: string): Ip | undefined {
  if (!host.includes(':') && !ipaddr.IPv4.isValidFourPartDecimal(host)) return undefined;
  return ipaddr.isValid(host) ? ipaddr.process(host) : undefined;
}

function rangeOf(address: string): [Ip, number] | undefined {
  const [ip, bits] = address.split('/');
  const from = ipOf(ip);
  if (!from) return undefined;
  const all = from.kind() === 'ipv4' ? 32 : 128;
  const size = bits === undefined ? all : /^\d{1,3}$/.test(bits) ? Number(bits) : -1;
  return size >= 0 && size <= all ? [from, size] : undefined;
}

/** Whether a host is one of an address's. */
export function covers(address: string, host: string): boolean {
  const name = plainHost(host);
  const ip = ipOf(name);
  const range = rangeOf(address);
  if (range) return !!ip && ip.kind() === range[0].kind() && (ip as ipaddr.IPv4).match(range as [ipaddr.IPv4, number]);
  // A name without a dot is a device's, not an ending: `com` isn't every .com.
  return !ip && (name === address || (address.includes('.') && name.endsWith(`.${address}`)));
}
export const coveredBy = (addresses: readonly string[], host: string) => addresses.some((address) => covers(address, host));

/** A name without a dot (`nas`): only the network it is asked in knows whose it is. */
export const isBareName = (host: string) => /^[^.:[\]]+\.?$/.test(host) && plainHost(host) !== 'localhost';

const NAME = /^(?=.{1,253}$)[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;

/**
 * An address as someone types it, put right: `http://NAS.local:5000/photos` → `nas.local`,
 * `192.168.1.7/24` → `192.168.1.0/24`. Undefined when it isn't one, or is far too wide.
 */
export function cleanAddress(typed: string): string | undefined {
  const text = plainHost(typed.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\*?\.(?=[a-z0-9])/i, ''));
  const range = rangeOf(text.replace(/[/?#]$/, ''));
  if (range) {
    const [ip, bits] = range;
    if (ip.range() === 'loopback' || bits < (ip.kind() === 'ipv4' ? 8 : 7)) return undefined;
    const bytes = ip.toByteArray().map((byte, i) => byte & (0xff00 >> Math.min(Math.max(bits - i * 8, 0), 8)));
    const from = written(ipaddr.fromByteArray(bytes));
    return bits === bytes.length * 8 ? from : `${from}/${bits}`;
  }
  const host = plainHost(text.replace(/[/?#].*$/, '').replace(/:\d+$/, ''));
  // `192.168.1.0/33` is a range gone wrong, not that one address.
  if (ipOf(host)) return /^[^/]+\/\d+$/.test(text) ? undefined : cleanAddress(host);
  // All digits and dots, and yet no address: a typing mistake.
  return NAME.test(host) && !/^[\d.]+$/.test(host) && host !== 'localhost' ? host : undefined;
}

/** What a network is made of; of one that isn't known, what every one has. */
export function tailnetAddresses(tailnet: Tailnet | undefined): string[] {
  if (!tailnet) return [...RANGES, ANY_SUFFIX];
  const out = [...RANGES, tailnet.suffix || ANY_SUFFIX];
  // Devices shared from other networks keep the names they have there.
  const named = [...tailnet.devices, ...tailnet.records].map(({ host }) => host);
  for (const host of named) if (!coveredBy(out, host)) out.push(host);
  out.push(...(tailnet.subnets.length > MAX_SUBNETS ? PRIVATE : tailnet.subnets));
  return out;
}

/** The device a name, long or short, is. */
export const deviceNamed = (tailnet: Tailnet | undefined, host: string) => {
  const name = plainHost(host);
  return tailnet?.devices.find((device) => device.name === name || device.host === name);
};

/** The IP address behind a name of the network, or an IP address itself; undefined for a name it doesn't know. */
export function addressIn(tailnet: Tailnet | undefined, host: string): string | undefined {
  const name = plainHost(host);
  const ip = ipOf(name);
  return (ip && written(ip)) ?? deviceNamed(tailnet, name)?.addresses[0] ?? tailnet?.records.find((record) => record.host === name)?.address;
}

const isNear = ({ names, suffix }: Tailnet, { name, host }: Device) => names && host === `${name}.${suffix}`;
const byAddress = ({ addresses: [ip], name }: Device) => (ip?.includes(':') ? `[${ip}]` : (ip ?? name));
/** Where a device opens: by its short name if it is one of this network's own, and names lead anywhere. */
export const deviceUrl = (tailnet: Tailnet, device: Device) => `http://${isNear(tailnet, device) ? device.name : tailnet.names ? device.host : byAddress(device)}/`;

/**
 * The same page of a device by its short name or its address: Chromium asks before it opens a site
 * without https that has a public name, such as `nas.example.ts.net`, and Tailscale encrypts it anyway.
 */
export function withoutPublicName(tailnet: Tailnet | undefined, url: string): string | undefined {
  const at = new URL(url);
  const device = deviceNamed(tailnet, at.hostname);
  if (!device || at.protocol !== 'http:' || !at.hostname.includes('.')) return undefined;
  at.hostname = isNear(tailnet!, device) ? device.name : byAddress(device);
  return at.href;
}

/** What was typed, when it starts with a device's name (`nas`, `nas:8080/photos`), as an address to open. */
export function deviceTyped<D extends { name: string; url: string }>(typed: string, devices: readonly D[]): { device: D; url: string } | undefined {
  const [, name = '', rest = ''] = /^([a-z0-9-]+)((?::\d{1,5})?(?:[/?#]\S*)?)$/i.exec(typed.trim()) ?? [];
  const device = devices.find((d) => d.name === name.toLowerCase());
  return device && { device, url: device.url.replace(/\/$/, '') + (rest || '/') };
}

// ---- what `tailscale status --json` says -----------------------------------------------------

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const string = (value: unknown) => (typeof value === 'string' ? value : '');
/** Names come from other people's devices too: only what can be one. */
const name = (value: unknown) => {
  const host = plainHost(string(value));
  return NAME.test(host) ? host : '';
};

interface PeerJson {
  DNSName?: unknown;
  TailscaleIPs?: unknown;
  AllowedIPs?: unknown;
  PrimaryRoutes?: unknown;
  Online?: unknown;
  ShareeNode?: unknown;
}

/** The parts Flecha uses of ipnstate.Status (tailscale/tailscale, ipn/ipnstate). Throws when it isn't one. */
export function parseStatus(json: string): TailscaleStatus {
  const raw = JSON.parse(json) as Record<string, unknown>;
  const said = string(raw?.BackendState);
  if (!said) throw new Error('Tailscale’s answer wasn’t understood');
  const current = (raw.CurrentTailnet ?? {}) as Record<string, unknown>;
  const peers = Object.values((raw.Peer ?? {}) as Record<string, PeerJson>);
  const self = raw.Self as PeerJson | undefined;
  const suffix = name(current.MagicDNSSuffix) || name(raw.MagicDNSSuffix);
  const devices: Device[] = [];
  const subnets = new Set<string>();
  for (const peer of [...(self ? [self] : []), ...peers]) {
    const addresses = list(peer.TailscaleIPs).map(string).filter((ip) => ipOf(ip));
    for (const route of [...list(peer.PrimaryRoutes), ...list(peer.AllowedIPs)].map(string)) {
      const range = rangeOf(route);
      // 0.0.0.0/0 is an exit node's: all of the internet, not a part of this network.
      const subnet = range && range[1] > 0 && !coveredBy([...RANGES, ...addresses], range[0].toString()) ? cleanAddress(route) : undefined;
      if (subnet) subnets.add(subnet);
    }
    const host = name(peer.DNSName);
    if (!host || peer.ShareeNode === true) continue;
    devices.push({ name: host.split('.')[0], host, addresses, online: peer === self || peer.Online === true });
  }
  const records = list(raw.ExtraRecords).flatMap((record) => {
    const { Name, Value } = (record ?? {}) as { Name?: unknown; Value?: unknown };
    const ip = ipOf(string(Value));
    return name(Name) && ip ? [{ host: name(Name), address: written(ip) }] : [];
  });
  const tailnet = suffix || devices.length ? { suffix, names: current.MagicDNSEnabled === true, devices, subnets: [...subnets], records } : undefined;
  return { ...stateOf(said), tailnet };
}

function stateOf(said: string): Pick<TailscaleStatus, 'state' | 'message'> {
  switch (said) {
    case 'Running':
      return { state: 'on' };
    case 'NeedsLogin':
      return { state: 'signin', message: 'Tailscale is signed out' };
    case 'NeedsMachineAuth':
      return { state: 'starting', message: 'An administrator of your network has to approve this device first' };
    case 'Stopped':
      return { state: 'off', message: 'Tailscale is turned off' };
    default:
      return { state: 'starting' };
  }
}

// ---- as patterns, for Chromium's rules and its proxy script -------------------------------------

const digits = (from: number, to: number) => (from === to ? String(from) : `[${from}-${to}]`);
/** One part of an IPv4 address, between two numbers. */
function octet(from: number, to: number): string {
  if (from === to) return String(from);
  if (from === 0 && to === 255) return '[0-9]+';
  const tens: string[] = [];
  for (let ten = Math.floor(from / 10); ten <= Math.floor(to / 10); ten++) tens.push(`${ten || ''}${digits(Math.max(from - ten * 10, 0), Math.min(to - ten * 10, 9))}`);
  return `(${tens.join('|')})`;
}

/**
 * The hosts of an address as a pattern, in what Chromium's rules (RE2) and a proxy script both
 * understand; an IPv6 one without its brackets. For an IPv6 range it may take in a little more
 * than the range, never less: such addresses are written shortened, zeros left out.
 */
export function hostPattern(address: string): string {
  const range = rangeOf(address);
  if (!range) return (address.includes('.') ? '([^/?#:@]*\\.)?' : '') + address.replace(/\./g, '\\.');
  const [ip, bits] = range;
  if (ip.kind() === 'ipv4') {
    return ip
      .toByteArray()
      .map((byte, i) => {
        const free = 8 - Math.min(Math.max(bits - i * 8, 0), 8);
        const from = byte & (0xff << free);
        return octet(from, from + (1 << free) - 1);
      })
      .join('\\.');
  }
  if (bits === 128) return written(ip);
  const { parts } = ip as ipaddr.IPv6;
  let pattern = '';
  for (let i = 0, left = bits; left > 0 && i < 8; i++, left -= 16) {
    // Zero groups may be shortened away: from there on, anything.
    if (parts[i] === 0) break;
    if (left >= 16) {
      pattern += `${parts[i].toString(16)}:`;
      continue;
    }
    // Four figures for sure when the first isn't 0.
    if (parts[i] >= 0x1000) {
      const known = Math.floor(left / 4);
      const figures = parts[i].toString(16);
      const next = Number.parseInt(figures[known], 16);
      const last = next + (1 << (4 - (left % 4))) - 1;
      pattern += figures.slice(0, known) + (left % 4 ? `[${Array.from({ length: last - next + 1 }, (_, n) => (next + n).toString(16)).join('')}]` : '');
    }
    break;
  }
  return `${pattern}[0-9a-f:.]*`;
}

/** The start of an address with one of these hosts, as Chromium writes it. */
export const urlPattern = (address: string) => `^(https?|wss?)://([^/?#]*@)?${address.includes(':') ? `\\[${hostPattern(address)}\\]` : hostPattern(address)}${END}`;
const END = '\\.?(:[0-9]+)?([/?#]|$)';
/** Any name without a dot. */
export const BARE_NAMES = `^(https?|wss?)://([^/?#]*@)?[^/?#:@.\\[]+${END}`;
/** An IPv4 address written inside an IPv6 one: a way around every pattern above, and nobody types it. */
export const INSIDE_IPV6 = '^(https?|wss?)://([^/?#]*@)?\\[::ffff:';
