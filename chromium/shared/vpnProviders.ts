/**
 * VPN providers whose servers Flecha can use without their app, for Settings › Connection. Each
 * way fills in what is there already (connection.ts): a proxy with a login, or a WireGuard file.
 *
 * Only what the provider's own pages say, read on 24 December 2026; the page is beside each entry.
 * What they don't settle isn't here:
 * - Mullvad's and IVPN's SOCKS5 proxies answer only inside their VPN, Proton VPN has none and
 *   Windscribe stopped its own in 2022.
 * - Surfshark's pages tell of no SOCKS5 server of its own (https://surfshark.com/learn/socks-proxy).
 * - Private Internet Access has scripts that make a WireGuard file, to run in a terminal, and no
 *   page to get one from (https://github.com/pia-foss/manual-connections).
 */
import type { ProxyKind, SavedProxy } from './connection';

export interface ProviderServer {
  host: string;
  country: string;
  city?: string;
}

export interface ProviderWay {
  kind: ProxyKind;
  /** The provider's page with the login or the file, for the person to open. */
  page: string;
  /** Where on it. */
  steps: string;
  /** A proxy's; a WireGuard file says by itself where to go. */
  port?: number;
  servers?: ProviderServer[];
}

export interface VpnProvider {
  id: string;
  name: string;
  /** What there is without the app, and with which plan. */
  about: string;
  ways: ProviderWay[];
}

export const VPN_PROVIDERS: readonly VpnProvider[] = [
  {
    id: 'nordvpn',
    name: 'NordVPN',
    // A subscription: https://support.nordvpn.com/hc/en-us/articles/51499280685457
    about: 'With a subscription: a SOCKS5 proxy in three countries, or a WireGuard file for a server you choose.',
    ways: [
      {
        kind: 'socks5',
        // Servers, port and login: https://support.nordvpn.com/hc/en-us/articles/20195967385745
        page: 'https://my.nordaccount.com/',
        steps: 'In Nord Account: NordVPN, Advanced settings, Set up NordVPN manually, Service credentials. They aren’t the email and password of your account.',
        port: 1080,
        servers: [
          { host: 'nl.socks.nordhold.net', country: 'Netherlands' },
          { host: 'amsterdam.nl.socks.nordhold.net', country: 'Netherlands', city: 'Amsterdam' },
          { host: 'se.socks.nordhold.net', country: 'Sweden' },
          { host: 'stockholm.se.socks.nordhold.net', country: 'Sweden', city: 'Stockholm' },
          { host: 'us.socks.nordhold.net', country: 'United States' },
          { host: 'atlanta.us.socks.nordhold.net', country: 'United States', city: 'Atlanta' },
          { host: 'chicago.us.socks.nordhold.net', country: 'United States', city: 'Chicago' },
          { host: 'dallas.us.socks.nordhold.net', country: 'United States', city: 'Dallas' },
          { host: 'los-angeles.us.socks.nordhold.net', country: 'United States', city: 'Los Angeles' },
          { host: 'new-york.us.socks.nordhold.net', country: 'United States', city: 'New York' },
          { host: 'phoenix.us.socks.nordhold.net', country: 'United States', city: 'Phoenix' },
        ],
      },
      {
        kind: 'wireguard',
        // https://support.nordvpn.com/hc/en-us/articles/51499280685457
        page: 'https://my.nordaccount.com/',
        steps: 'In Nord Account: NordVPN, Advanced settings, Set up NordVPN manually. Choose a country and a server, then WireGuard and Download config.',
      },
    ],
  },
  {
    id: 'protonvpn',
    name: 'Proton VPN',
    // The free plan has the file: https://protonvpn.com/support/wireguard-configurations/
    // No SOCKS5, "and we never will": https://protonvpn.com/support/socks5
    about: 'A WireGuard file, with the free plan too.',
    ways: [
      {
        kind: 'wireguard',
        page: 'https://account.protonvpn.com/login',
        steps: 'Once signed in: Downloads, WireGuard configuration. Name it, choose a server, then Create and Download.',
      },
    ],
  },
  {
    id: 'mullvad',
    name: 'Mullvad',
    // Its proxy answers only in the VPN: https://mullvad.net/en/help/socks5-proxy
    about: 'A WireGuard file. Its SOCKS5 proxy can’t be used by itself: it answers only inside the VPN.',
    ways: [
      {
        kind: 'wireguard',
        // https://mullvad.net/en/help/easy-wireguard-mullvad-setup-linux
        page: 'https://mullvad.net/en/account/wireguard-config',
        steps: 'Generate a key, choose a location, then download the file. Each device needs a key of its own.',
      },
    ],
  },
  {
    id: 'surfshark',
    name: 'Surfshark',
    // https://support.surfshark.com/hc/en-us/articles/6589668178706
    about: 'A WireGuard file, with a subscription.',
    ways: [
      {
        kind: 'wireguard',
        // Without a key pair first, a file without a key: https://support.surfshark.com/hc/en-us/articles/6585805595666
        page: 'https://my.surfshark.com/home/dashboard',
        steps: 'VPN, Manual setup, Desktop or mobile, WireGuard. Generate a new key pair first, or the file comes without its key; then choose a location and download.',
      },
    ],
  },
  {
    id: 'pia',
    name: 'Private Internet Access',
    // Server, port, login and "without the PIA VPN app": https://www.privateinternetaccess.com/blog/socks5-vpn/
    about: 'With a subscription: a SOCKS5 proxy in the Netherlands, the only place it has one.',
    ways: [
      {
        kind: 'socks5',
        page: 'https://www.privateinternetaccess.com/account/client-sign-in',
        steps: 'Once signed in: Downloads, then Generate under VPN Settings. This login isn’t the one of your account.',
        port: 1080,
        servers: [{ host: 'proxy-nl.privateinternetaccess.com', country: 'Netherlands' }],
      },
    ],
  },
  {
    id: 'ivpn',
    name: 'IVPN',
    // Its proxy answers only in the VPN: https://www.ivpn.net/knowledgebase/general/socks5-proxy-service
    about: 'A WireGuard file. Its SOCKS5 proxy can’t be used by itself: it answers only inside the VPN.',
    ways: [
      {
        kind: 'wireguard',
        // https://www.ivpn.net/setup/macos-wireguard/
        page: 'https://www.ivpn.net/account/wireguard-config',
        steps: 'Generate a key, choose a server, then download the zip archive and open it: the file is inside.',
      },
    ],
  },
  {
    id: 'windscribe',
    name: 'Windscribe',
    // https://windscribe.com/knowledge-base/articles/where-do-i-access-my-wireguard-configs
    // https://windscribe.com/knowledge-base/articles/why-was-socks5-discontinued
    about: 'A WireGuard file, with a paid plan only: the free one doesn’t have it.',
    ways: [
      {
        kind: 'wireguard',
        page: 'https://windscribe.com/myaccount/config-generator',
        steps: 'In the Config Generator, WireGuard: choose a location, then Download Config.',
      },
    ],
  },
];

/** "NordVPN Netherlands", "NordVPN New York"; the provider's name alone when it has a single server. */
export const serverName = (provider: VpnProvider, way: ProviderWay, server: ProviderServer) =>
  way.servers?.length === 1 ? provider.name : `${provider.name} ${server.city ?? server.country}`;

/** The proxy a provider's form makes, ready to save. */
export function providerProxy(provider: VpnProvider, way: ProviderWay, server: ProviderServer, username: string): Partial<SavedProxy> {
  return { name: serverName(provider, way, server), kind: way.kind, host: server.host, port: way.port, username };
}

/** Which provider and server a saved proxy is, for its form; nothing for one that was renamed or made by hand. */
export function providerOf(proxy: SavedProxy, providers = VPN_PROVIDERS): { provider: VpnProvider; way: ProviderWay; server: ProviderServer } | undefined {
  for (const provider of providers) {
    for (const way of provider.ways) {
      const server = way.kind === proxy.kind && way.port === proxy.port ? way.servers?.find(({ host }) => host === proxy.host) : undefined;
      if (server && serverName(provider, way, server) === proxy.name) return { provider, way, server };
    }
  }
  return undefined;
}

/** Whether a WireGuard file has its own key in it: some providers' come without, or with words in its place. */
export const hasPrivateKey = (file: string) => /^\s*PrivateKey\s*=\s*[A-Za-z0-9+/]{43}=\s*([#;].*)?$/im.test(file);
