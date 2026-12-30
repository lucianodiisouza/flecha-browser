/**
 * How Flecha's windows reach the web: directly, through Tor, or through a proxy, and in what
 * order. The rules only, without a browser or Node, for the shell (which tells Chromium where
 * to send pages), the native host (whose relay sends them on) and Settings (which draws the way).
 *
 * Everything that isn't direct goes to the relay (native-host/relay.ts) on 127.0.0.1. The rule
 * the rest hangs on: a page either takes the way that was chosen or fails. Nothing here ever
 * answers "direct" because a piece is missing.
 */

import type { TailscalePlan, TailscaleStatus } from './tailnet';

export type ProxyKind = 'socks5' | 'http' | 'https' | 'wireguard';

export interface SavedProxy {
  id: string;
  name: string;
  kind: ProxyKind;
  /** Unused for WireGuard, whose file (in the keychain) says where to go. */
  host: string;
  port: number;
  username?: string;
  /** The password, or the WireGuard file, is in the keychain under secretName(id). */
  hasSecret?: boolean;
  /** Reached through Tor (you → Tor → proxy → site). Never for WireGuard: Tor carries only TCP. */
  overTor?: boolean;
}

/** 'direct', 'tor' or a saved proxy's id. */
export type Choice = string;

export interface ConnectionSettings {
  normal: Choice;
  /** The proxy Tor itself goes through (you → proxy → Tor → site). */
  torThrough?: string;
  /** Offers a site's onion version when it says it has one (Onion-Location). */
  offerOnion: boolean;
  proxies: SavedProxy[];
}

export const DEFAULT_CONNECTION: ConnectionSettings = { normal: 'direct', offerOnion: true, proxies: [] };

/**
 * The two ways there are at a time: the one chosen for normal windows, and Tor windows'. A
 * window of its own (native-host/privateWindow.ts) takes either.
 */
export type RouteName = 'normal' | 'tor';
export const ROUTES: readonly RouteName[] = ['normal', 'tor'];

/** What a route goes through, in order: 'tor' or a proxy's id. Empty: direct. */
export type Hops = string[];

/** What the shell asks of the native host. */
export interface ConnectionPlan {
  proxies: SavedProxy[];
  routes: Record<RouteName, Hops>;
  torThrough?: string;
  /** Asks to be told of macOS's own proxy (`ConnectionStatus.macProxy`). */
  watchMacProxy?: boolean;
  /** Tailscale in some Spaces and tabs (shell/tailscale.ts); unset while that is off. */
  tailscale?: TailscalePlan;
}

export interface TorStatus {
  state: 'off' | 'missing' | 'starting' | 'on' | 'failed';
  /** 0–100, as Tor says it. */
  progress: number;
  message?: string;
}

/** What the native host says back. */
export interface ConnectionStatus {
  /** Where Chromium sends pages, and the password only the shell knows. */
  relay?: { port: number; password: string };
  tor: TorStatus;
  /** Why a proxy can't be used now, by id; gone once it works again. */
  problems: Record<string, string>;
  /** Private windows that are open. */
  windows?: number;
  tailscale?: TailscaleStatus;
  /**
   * Whether macOS has a proxy set, which a setting of Flecha's would take the place of: once asked for
   * (`watchMacProxy`), or while Tailscale is kept to some tabs. Null when it can't be told, or it was
   * only asked for the onion sites and there is no Tor here to open one with.
   */
  macProxy?: boolean | null;
}

/** Answered by the relay itself, never sent on: proof that pages go through it (native-host/relay.ts). */
export const RELAY_HOST = 'relay.flecha.invalid';
export const RELAY_KEY_HEADER = 'x-flecha-key';
/**
 * What a private window's own Flecha is started on, with the window's name after the #. Also in
 * its proxy settings, by which its shell knows that this Flecha is one.
 */
export const WINDOW_HOST = 'window.flecha.invalid';

export interface WindowOptions {
  route: RouteName;
  /** The page it is opened for. */
  url?: string;
  /** Your preferences, as incognito windows follow them. */
  preferences?: unknown;
}

/** What a private window's shell gets from the relay as it starts. */
export interface WindowClaim extends Omit<WindowOptions, 'route'> {
  password: string;
}

/** What the relay tells a shell that asks it how things are. */
export interface RelayAnswer extends RouteState {
  route: RouteName;
  /** "Tor", "Home VPN, then Tor". */
  way: string;
  tor: boolean;
  /** What sites see: a Tor relay, or a proxy that is reached through Tor. */
  exit: 'tor' | 'proxy';
  /** Why the site asked about didn't open. */
  why?: string;
}

export const secretName = (id: string) => `proxy ${id}`;

// ---- addresses --------------------------------------------------------------------

/** A host in .onion, however it is written. */
export const isOnionHost = (host: string) => /(^|\.)onion\.?$/i.test(host);

/** Whether an address is an onion site's. Anything that keeps or looks up addresses asks this first. */
export function isOnion(address: string | undefined): boolean {
  try {
    return !!address && isOnionHost(new URL(address).hostname);
  } catch {
    return false;
  }
}

/** This computer: Chromium never sends these to a proxy, and they go no further than here. */
export function isLoopback(address: string | undefined): boolean {
  try {
    const { hostname } = new URL(address ?? '');
    return /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i.test(hostname);
  } catch {
    return false;
  }
}

/** Second-level names that are a registry's, not a site's: bbc.co.uk is a site, co.uk isn't. */
const REGISTRY = /^(ac|co|com|edu|gob|gouv|go|gov|mil|ne|net|nom|or|org|sch)$/;

/**
 * The site a host belongs to, close enough to give each its own Tor circuit. Without the
 * public suffix list a few sites share one, which costs some separation and breaks nothing.
 */
export function siteOf(host: string): string {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (/^[\d.]+$/.test(name) || name.includes(':')) return name;
  const labels = name.split('.');
  const long = labels.length > 2 && labels.at(-1)!.length === 2 && REGISTRY.test(labels.at(-2)!);
  return labels.slice(long ? -3 : -2).join('.');
}

// ---- which way ----------------------------------------------------------------------

const proxyOf = (settings: Pick<ConnectionSettings, 'proxies'>, id: string | undefined) => settings.proxies.find((p) => p.id === id);

/** What a choice goes through, in order. A choice that is gone isn't direct: see `missing`. */
export function hopsFor(choice: Choice, settings: ConnectionSettings): Hops {
  if (choice === 'direct') return [];
  const before = settings.torThrough ? [settings.torThrough] : [];
  if (choice === 'tor') return [...before, 'tor'];
  return proxyOf(settings, choice)?.overTor ? [...before, 'tor', choice] : [choice];
}

export function planFor(settings: ConnectionSettings): ConnectionPlan {
  const routes = {
    normal: hopsFor(settings.normal, settings),
    tor: hopsFor('tor', settings),
  };
  return {
    proxies: settings.proxies,
    routes,
    torThrough: settings.torThrough,
  };
}

/** Whether the native host has anything to do for these settings. */
export const needsRelay = (plan: ConnectionPlan) => plan.routes.normal.length > 0 || !!plan.tailscale?.relay;

export interface RouteState {
  state: 'ready' | 'starting' | 'down';
  progress?: number;
  message?: string;
}

/** How a route is doing. `status` is undefined while the native host isn't there. */
export function routeState(hops: Hops, status: ConnectionStatus | undefined, proxies: SavedProxy[]): RouteState {
  if (!hops.length) return { state: 'ready' };
  if (!status?.relay) return { state: 'starting' };
  for (const hop of hops) {
    if (hop === 'tor') continue;
    if (!proxies.some((p) => p.id === hop)) return { state: 'down', message: 'The proxy chosen here was removed.' };
    if (status.problems[hop]) return { state: 'down', message: status.problems[hop] };
  }
  if (hops.includes('tor')) {
    const { state, progress, message } = status.tor;
    if (state === 'on') return { state: 'ready' };
    if (state === 'missing' || state === 'failed') return { state: 'down', message };
    return { state: 'starting', progress, message };
  }
  return { state: 'ready' };
}

// ---- what Chromium is told --------------------------------------------------------------

/** The two shapes of chrome.proxy.ProxyConfig used here. */
export type ProxyConfig =
  | { mode: 'pac_script'; pacScript: { data: string; mandatory: true } }
  | { mode: 'fixed_servers'; rules: { singleProxy: { scheme: 'http'; host: string; port: number }; bypassList?: string[] } };

/** Every page fails, this computer's own servers aside: Chromium asks no proxy script about those. */
export const HOLD: ProxyConfig = {
  mode: 'pac_script',
  // With `mandatory`, a script that throws fails the page. Without it Chromium would go direct,
  // as it does for an answer it can't read, whatever `mandatory` says: so this throws.
  pacScript: { data: "function FindProxyForURL() { throw new Error('Flecha holds pages until the connection is back'); }", mandatory: true },
};

/** Every page to the relay. One proxy and no "DIRECT" after it: a dead relay fails the page. */
export const throughRelay = (port: number): ProxyConfig => ({ mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port } } });

/** Nothing listens on this port. */
export const NOWHERE = 1;

/** Patterns for every host but the onion ones: a bypass list can't say "all but". */
function allButOnion(): string[] {
  const end = '.onion';
  const hosts = [...end].flatMap((letter, i) => {
    const rest = end.slice(i + 1);
    const others = [...'abcdefghijklmnopqrstuvwxyz0123456789-_.'].filter((c) => c !== letter).map((c) => `*${c}${rest}`);
    // A host that is no longer than that itself: "on", say.
    return i > 0 && rest ? [...others, rest] : others;
  });
  // A name may end with a dot, an onion one too.
  return [...hosts.filter((pattern) => pattern !== '*.'), ...hosts.map((pattern) => `${pattern}.`), '::/0'];
}

/**
 * Onion sites to a proxy that isn't there, and everything else direct. Chromium looks names up
 * before it has read a rule as it starts, and as it connects ahead of a page a rule then stops:
 * only a proxy keeps it from that. A list rather than a script, which takes a process of its own.
 */
export const ONION_NOWHERE: ProxyConfig = { mode: 'fixed_servers', rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: NOWHERE }, bypassList: allButOnion() } };
export const isOnionNowhere = (config: ProxyConfig | undefined) => config?.mode === 'fixed_servers' && config.rules?.singleProxy?.port === NOWHERE;

/** What normal windows' proxy setting should be; undefined leaves macOS's own. */
export function proxyConfig(hops: Hops, status: ConnectionStatus | undefined): ProxyConfig | undefined {
  if (!hops.length) return undefined;
  const port = status?.relay?.port;
  return port ? throughRelay(port) : HOLD;
}

// ---- in words ------------------------------------------------------------------------------

export const KIND_NAMES: Record<ProxyKind, string> = { socks5: 'SOCKS5', http: 'HTTP', https: 'HTTPS', wireguard: 'WireGuard' };
/** Whether the way to the proxy itself is encrypted. */
const sealed = (proxy: SavedProxy | undefined) => proxy?.kind === 'https' || proxy?.kind === 'wireguard';

export const hopName = (hop: string, settings: Pick<ConnectionSettings, 'proxies'>) => (hop === 'tor' ? 'Tor' : (proxyOf(settings, hop)?.name ?? 'Removed proxy'));

/** "Tor", "Home VPN", "Tor, then Home VPN": a route's name. */
export const routeName = (hops: Hops, settings: Pick<ConnectionSettings, 'proxies'>) => (hops.length ? hops.map((hop) => hopName(hop, settings)).join(', then ') : 'Direct');

/** What a proxy reached through Tor gives away when the way to it isn't encrypted; nothing when it is. */
export const seenBehindTor = (proxy: SavedProxy) =>
  sealed(proxy) ? undefined : `The last Tor relay, which anyone can run, can read your username and password for ${proxy.name} and the names of the sites: nothing is encrypted between the two.`;

/** Who sees what along a route, one plain sentence each. */
export function whoSees(hops: Hops, settings: Pick<ConnectionSettings, 'proxies'>): string[] {
  if (!hops.length) return ['Sites see your address.', 'Your internet provider sees which sites you open.'];
  const first = hops[0];
  const last = hops.at(-1)!;
  const name = (hop: string) => hopName(hop, settings);
  const open = first !== 'tor' && !sealed(proxyOf(settings, first));
  const lines = [last === 'tor' ? 'Sites see the address of a Tor relay, not yours.' : `Sites see ${name(last)}’s address, not yours.`];
  if (hops.length === 1 && first === 'tor') {
    lines.push('Your internet provider sees that you use Tor, not which sites you open.');
  } else if (hops.length === 1) {
    lines.push(`${name(first)} knows your address and sees which sites you open.`);
    lines.push(open ? 'The way there isn’t encrypted, so your internet provider sees the sites too.' : `Your internet provider sees only that you connect to ${name(first)}.`);
  } else {
    if (first !== 'tor') {
      lines.push(`${name(first)} knows your address and sees that you use Tor, not which sites you open.`);
      lines.push(open ? `The way there isn’t encrypted, so your internet provider sees that you use Tor through ${name(first)}.` : `Your internet provider sees only that you connect to ${name(first)}.`);
    } else lines.push('Your internet provider sees that you use Tor, not which sites you open.');
    if (last !== 'tor') {
      lines.push(`${name(last)} sees which sites you open and your account with it, not your address: everything you do is tied to that account.`);
      const seen = seenBehindTor(proxyOf(settings, last) ?? ({ name: name(last) } as SavedProxy));
      if (seen) lines.push(seen);
    }
  }
  return lines;
}

// ---- keeping the settings in order -----------------------------------------------------------

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function cleanProxy(raw: Partial<SavedProxy> | undefined): SavedProxy | undefined {
  const kind = raw?.kind;
  if (!raw || !kind || !(kind in KIND_NAMES) || !/^[A-Za-z0-9-]{1,40}$/.test(raw.id ?? '') || raw.id === 'tor' || raw.id === 'direct') return undefined;
  const host = text(raw.host, 253).replace(/^\[(.*)\]$/, '$1');
  const port = Number(raw.port);
  if (kind !== 'wireguard' && (!/^[A-Za-z0-9._:-]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535)) return undefined;
  return {
    id: raw.id!,
    name: text(raw.name, 40) || (kind === 'wireguard' ? 'WireGuard' : host),
    kind,
    host: kind === 'wireguard' ? '' : host,
    port: kind === 'wireguard' ? 0 : port,
    username: kind === 'wireguard' ? undefined : text(raw.username, 255) || undefined,
    hasSecret: !!raw.hasSecret,
    overTor: kind !== 'wireguard' && !!raw.overTor,
  };
}

/**
 * Settings as saved or sent by a page, put right. A choice naming a proxy that is gone stays
 * as it is: those windows then hold their pages and say why, rather than go direct.
 */
export function cleanConnection(raw: Partial<ConnectionSettings> | undefined): ConnectionSettings {
  const proxies = (Array.isArray(raw?.proxies) ? raw.proxies : []).map(cleanProxy).filter((p): p is SavedProxy => !!p);
  const choice = (value: unknown, fallback: string) => (typeof value === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(value) ? value : fallback);
  const torThrough = choice(raw?.torThrough, '');
  // Tor through a proxy that is itself behind Tor would wait for itself.
  for (const proxy of proxies) if (proxy.id === torThrough) proxy.overTor = false;
  return {
    normal: choice(raw?.normal, 'direct'),
    torThrough: torThrough || undefined,
    offerOnion: raw?.offerOnion !== false,
    proxies,
  };
}
