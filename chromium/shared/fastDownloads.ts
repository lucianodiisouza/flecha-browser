/**
 * Faster downloads: one big file taken in pieces through several of the computer's connections
 * at once (Wi-Fi, Ethernet, a phone sharing its own by USB). What the shell
 * (shell/fastDownloads.ts), the native host (native-host/fastDownload.ts) and Settings share.
 */

/** Below this a second connection doesn't have the time to help. */
export const FAST_MIN_SIZE = 20 * 1000 * 1000;

/** One of the computer's own ways to the internet; never a VPN. */
export interface NetworkConnection {
  /** What its switch in Settings is remembered under. */
  key: string;
  /** As macOS names it: "Wi-Fi", "iPhone USB". */
  name: string;
  /** Plugged in, with an address and a router. */
  active: boolean;
  /** Mobile data, or what could be: only used once it has been switched on. */
  metered: boolean;
}

/** The switches that were touched, by `NetworkConnection.key`. */
export type ConnectionChoices = Record<string, boolean>;

export const isSwitchedOn = (connection: NetworkConnection, choices: ConnectionChoices) =>
  Object.hasOwn(choices, connection.key) ? choices[connection.key] === true : !connection.metered;

/** What the computer has, and what keeps Flecha from using more than one of them. */
export interface NetworkState {
  connections: NetworkConnection[];
  /** All traffic goes through a VPN or a proxy (or it can't be told that it doesn't). */
  inTheWay?: 'vpn' | 'proxy';
}

/** What proves that a piece comes from the same file as the rest: one of the two. */
export interface Validator {
  etag?: string;
  lastModified?: string;
}

/** What the native host needs to fetch the file Chromium has begun to download. */
export interface FastDownloadJob {
  /** Chromium's id for the download. */
  id: string;
  /** Where the redirects ended: the host follows none, so what is in `headers` goes nowhere else. */
  url: string;
  /** What Chromium sent with its own request: cookies, referrer, user agent, languages. */
  headers: Array<[name: string, value: string]>;
  /** The server's address, as Chromium found it. */
  address?: string;
  validator: Validator;
  total: number;
  /** Where Chromium was going to save it. */
  path: string;
  choices: ConnectionChoices;
}

export type FastDownloadUpdate =
  /** Two connections get the file. Chromium's own download can wait (`adoptFastDownload`). */
  | { state: 'running'; received: number; speed: number; connections: string[] }
  | { state: 'done'; path: string }
  /** Nothing is left of it: Chromium's own download goes on. */
  | { state: 'failed'; reason: string };
