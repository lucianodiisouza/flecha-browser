/**
 * Talking to the person's own torrent app: qBittorrent through its Web UI's API, Transmission
 * through its RPC. Flecha downloads no torrent itself; it hands them over and asks how they do.
 *
 * Written from the apps' own documentation, read on 24 December 2026:
 * - qBittorrent 5: https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-(qBittorrent-5.0)
 *   and https://github.com/qbittorrent/qBittorrent/blob/master/WebAPI_Changelog.md
 * - Transmission 4: https://github.com/transmission/transmission/blob/main/docs/rpc-spec.md, and
 *   https://github.com/transmission/transmission/blob/4.0.6/docs/rpc-spec.md for 4.0 and before
 *
 * The known client modules for both (@ctrl/qbittorrent, @ctrl/transmission) need Node: they set
 * the Cookie header and read Set-Cookie, which a browser allows no page. They also log in again
 * by themselves when a password is refused, which gets you banned.
 */
import type { TorrentSettings } from '../../shared/types';
import { plainText } from './torrents';

export type TorrentAppId = 'qbittorrent' | 'transmission';

/** `turnOn` is where the app's own settings let Flecha in. */
export const TORRENT_APPS: Record<TorrentAppId, { name: string; address: string; turnOn: string }> = {
  qbittorrent: { name: 'qBittorrent', address: 'http://localhost:8080', turnOn: 'its Web UI (in its settings, under WebUI)' },
  transmission: { name: 'Transmission', address: 'http://localhost:9091/transmission/rpc', turnOn: 'remote access (in its settings, under Remote)' },
};

export interface TorrentLogin {
  address: string;
  username: string;
  password: string;
}

/** Why an app didn't do what was asked; problemText puts each into words. */
export type TorrentProblem =
  /** Nothing answers at the address: the app isn't open, or its Web UI is off. */
  | 'offline'
  /** Something answers, but it isn't this app. */
  | 'notTheApp'
  /** It is the app, and it takes no requests by that address, or from this computer. */
  | 'address'
  | 'password'
  /** Too many refused passwords: it takes none for a while. */
  | 'banned'
  | 'badTorrent'
  | 'failed';

export class TorrentError extends Error {
  problem: TorrentProblem;
  /** `detail` is the app's own words, if it had any. */
  constructor(problem: TorrentProblem, detail = '') {
    super(detail || problem);
    this.problem = problem;
  }
}

/** `open`: whether the app is open on this computer, when that is known. */
export function problemText(app: TorrentAppId, address: string, err: unknown, open?: boolean): string {
  const { name, turnOn } = TORRENT_APPS[app];
  const { host, hostname } = new URL(address);
  const problem = err instanceof TorrentError ? err.problem : 'failed';
  switch (problem) {
    case 'offline':
      if (open === false) return `${name} isn’t open on this computer.`;
      if (open) return `${name} is open, but nothing answers at ${host}. Turn on ${turnOn}, or check the port.`;
      return `Nothing answers at ${host}. Open ${name}, turn on ${turnOn} and check the address.`;
    case 'notTheApp':
      return `Something other than ${name} answers at ${host}. Check the address and the port.`;
    case 'address':
      return app === 'qbittorrent'
        ? `qBittorrent refuses the address ${hostname}. Add it to the server domains in its settings, under WebUI, or use an IP address.`
        : 'Transmission refuses this computer or this address. Check the addresses it allows in its settings, under Remote.';
    case 'password':
      return `${name} refused the user name or the password.`;
    case 'banned':
      return `${name} has blocked this computer after too many wrong passwords. Wait an hour or reopen ${name}, then test again.`;
    case 'badTorrent':
      return `${name} says this isn’t a torrent it can read.`;
    default:
      // The app's own words, when it gave some.
      return err instanceof TorrentError && err.message !== problem ? `${name}: ${plainText(err.message)}` : `${name} couldn’t do that.`;
  }
}

/** What Settings asks to change; a field left out stays as it is. */
export interface TorrentPatch {
  app?: TorrentAppId | 'system' | 'off';
  address?: string;
  username?: string;
  password?: string;
}

/**
 * The settings after a change. A password belongs to the address it was typed for: another app
 * or another address forgets it, so it is never sent anywhere else.
 */
export function changeTorrents(now: TorrentSettings | undefined, patch: TorrentPatch): TorrentSettings | undefined {
  let next = now;
  if (patch.app === 'off') return undefined;
  if (patch.app === 'system' && now?.app !== 'system') next = { app: 'system', address: '', username: '', password: '' };
  if ((patch.app === 'qbittorrent' || patch.app === 'transmission') && now?.app !== patch.app) {
    next = { app: patch.app, address: TORRENT_APPS[patch.app].address, username: '', password: '' };
  }
  if (!next || next.app === 'system') return next;
  if (typeof patch.address === 'string') {
    const address = torrentAddress(next.app, patch.address || TORRENT_APPS[next.app].address);
    if (address && address !== next.address) next = { ...next, address, password: '', refused: undefined };
  }
  if (typeof patch.username === 'string' && patch.username !== next.username) next = { ...next, username: patch.username, refused: undefined };
  if (typeof patch.password === 'string') next = { ...next, password: patch.password, refused: undefined };
  return next;
}

export type TorrentState = 'downloading' | 'waiting' | 'checking' | 'paused' | 'seeding' | 'done' | 'error';

export interface TorrentStatus {
  hash: string;
  name: string;
  state: TorrentState;
  /** 0 to 1. */
  progress: number;
  /** In bytes; 0 while a magnet link's details aren't there yet. */
  size: number;
  /** Bytes per second. */
  speed: number;
  /** The same, of what it shares. */
  up?: number;
  /** Those who have all of it, and those who don't yet. */
  seeders?: Peers;
  leechers?: Peers;
  /** Seconds until it is all there, as the app reckons. */
  left?: number;
}

export interface Peers {
  /** How many the app is connected to, where it says. */
  connected?: number;
  /** How many there are, as far as the tracker knows. */
  all?: number;
}
/** Apps say -1 for what they don't know. */
const count = (value: unknown) => (typeof value === 'number' && value >= 0 ? value : undefined);
/** qBittorrent's "never" is 100 days. */
const seconds = (value: unknown) => (typeof value === 'number' && value > 0 && value < 8_640_000 ? value : undefined);

const isDone = (t: TorrentStatus) => t.state === 'done' || t.state === 'seeding';

type Added = NonNullable<TorrentSettings['added']>;
/**
 * Those added from Flecha, after the app's answer about them: one removed there is forgotten, and
 * which are finished is kept for when the app is closed. The same list when nothing changed.
 */
export function followAdded(added: Added, found: TorrentStatus[]): Added {
  const next = added.flatMap((a) => {
    const status = found.find((t) => a.hashes.includes(t.hash));
    return !status ? [] : isDone(status) === !!a.done ? [a] : [{ ...a, done: isDone(status) }];
  });
  return next.length === added.length && next.every((a, i) => a === added[i]) ? added : next;
}

export type TorrentSource = { magnet: string } | { file: Uint8Array<ArrayBuffer>; name: string };

export interface TorrentApp {
  /** Where it saves by itself; also what shows that the address and the login are right. */
  folder(): Promise<string>;
  /** Resolves with the hash the app gave it, when it says. `folder` only when it isn't the app's own. */
  add(torrent: TorrentSource, folder?: string): Promise<string | undefined>;
  list(hashes: string[]): Promise<TorrentStatus[]>;
  pause(hash: string): Promise<void>;
  resume(hash: string): Promise<void>;
  remove(hash: string, deleteFiles: boolean): Promise<void>;
}

/** How long an app gets to answer; one on this computer or this network needs far less. */
const TIMEOUT = 8000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The address as typed, completed; undefined when it isn't one. A login written into it is left out. */
export function torrentAddress(app: TorrentAppId, typed: string): string | undefined {
  const input = typed.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `http://${input}`);
  } catch {
    return undefined;
  }
  // Chromium takes a sentence for a host name, with its spaces escaped.
  if (!/^https?:$/.test(url.protocol) || !url.hostname || url.hostname.includes('%')) return undefined;
  let path = url.pathname.replace(/\/+$/, '');
  // Transmission's web page is beside its RPC, and is the address people know.
  if (app === 'transmission') path = path.replace(/^$|\/web(\/index\.html)?$/, '') || '/transmission';
  if (app === 'transmission' && !path.endsWith('/rpc')) path += '/rpc';
  return `${url.origin}${path}`;
}

/** A redirect is never followed: the login would go with it to an address nobody chose. */
async function request(fetch: Fetch, url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT), ...init, redirect: 'manual' });
  } catch {
    throw new TorrentError('offline');
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw new TorrentError('notTheApp');
  return res;
}

const number = (value: unknown) => (Number.isFinite(value) ? Math.max(0, value as number) : 0);
const share = (value: unknown) => Math.min(1, number(value));

// ---- qBittorrent ------------------------------------------------------------------

/** qBittorrent 5 says stopped where 4 said paused. */
function qbittorrentState(state: string): TorrentState {
  if (state === 'error' || state === 'missingFiles') return 'error';
  if (/^(paused|stopped)UP$/.test(state)) return 'done';
  if (/^(paused|stopped)DL$/.test(state)) return 'paused';
  if (/^checking|^(allocating|moving)$/.test(state)) return 'checking';
  if (/UP$|^uploading$/.test(state)) return 'seeding';
  if (/^(downloading|forcedDL|stalledDL)$/.test(state)) return 'downloading';
  return 'waiting';
}

/**
 * The session is a cookie the browser keeps, as for any site. qBittorrent turns away requests
 * whose Origin isn't its own address, which torrents.ts sees to: a page can't set that header.
 */
export function qbittorrent(login: TorrentLogin, fetch: Fetch): TorrentApp {
  const api = (path: string, init: RequestInit = {}) => request(fetch, `${login.address}/api/v2/${path}`, { credentials: 'include', ...init });
  const form = (fields: Record<string, string>): RequestInit => ({ method: 'POST', body: new URLSearchParams(fields) });

  /**
   * One attempt, never repeated: qBittorrent bans an address after a few refused passwords. The
   * version is asked first, since that needs no password, so it only goes to an app that wants one.
   */
  async function logIn() {
    const probe = await api('app/version');
    // Before even looking at the session: the Host or Origin header isn't one it accepts.
    if (probe.status === 401) throw new TorrentError('address');
    if (probe.ok && /^v?\d+\.\d/.test(await probe.text())) return;
    if (probe.status !== 403) throw new TorrentError('notTheApp');
    const res = await api('auth/login', form({ username: login.username, password: login.password }));
    if (res.status === 403) throw new TorrentError('banned');
    // 401 since 5.2; before, 200 and "Fails.".
    if (res.status === 401 || (res.ok && (await res.text()).trim() === 'Fails.')) throw new TorrentError('password');
    if (!res.ok) throw new TorrentError('notTheApp');
  }

  let session: Promise<void> | undefined;
  /** Logs in once for everything asked meanwhile, and again when the session has run out. */
  async function call(path: string, init?: RequestInit): Promise<Response> {
    for (let again = false; ; again = true) {
      session ??= logIn();
      const mine = session;
      try {
        await mine;
      } catch (err) {
        if (session === mine) session = undefined;
        throw err;
      }
      const res = await api(path, init);
      if (res.status !== 403 && res.status !== 401) return res;
      if (session === mine) session = undefined;
      if (again) throw new TorrentError('failed');
    }
  }

  async function act(path: string, fields: Record<string, string>, before5?: string) {
    let res = await call(`torrents/${path}`, form(fields));
    if (res.status === 404 && before5) res = await call(`torrents/${before5}`, form(fields));
    if (!res.ok) throw new TorrentError('failed');
  }

  return {
    async folder() {
      const res = await call('app/defaultSavePath');
      if (!res.ok) throw new TorrentError('notTheApp');
      return (await res.text()).trim();
    },
    async add(torrent, folder) {
      const body = new FormData();
      if ('magnet' in torrent) body.set('urls', torrent.magnet);
      else body.set('torrents', new Blob([torrent.file], { type: 'application/x-bittorrent' }), 'flecha.torrent');
      if (folder) body.set('savepath', folder);
      const res = await call('torrents/add', { method: 'POST', body });
      if (res.status === 415) throw new TorrentError('badTorrent');
      const text = (await res.text()).trim();
      // 5.2 answers 409 when it added nothing, and those before "Fails.": it has that torrent already, most often.
      if (!res.ok || text === 'Fails.') throw new TorrentError('failed');
      try {
        const [hash] = (JSON.parse(text) as { added_torrent_ids?: string[] }).added_torrent_ids ?? [];
        return hash?.toLowerCase();
      } catch {
        // "Ok.", before 5.2.
        return undefined;
      }
    },
    async list(hashes) {
      const res = await call(`torrents/info?hashes=${hashes.join('|')}`);
      const rows = res.ok ? ((await res.json().catch(() => undefined)) as Array<Record<string, unknown>> | undefined) : undefined;
      if (!Array.isArray(rows)) throw new TorrentError('failed');
      return rows.map((t) => ({
        hash: String(t.hash).toLowerCase(),
        name: String(t.name ?? ''),
        state: qbittorrentState(String(t.state)),
        progress: share(t.progress),
        size: number(t.size),
        speed: number(t.dlspeed),
        up: number(t.upspeed),
        seeders: { connected: count(t.num_seeds), all: count(t.num_complete) },
        leechers: { connected: count(t.num_leechs), all: count(t.num_incomplete) },
        left: seconds(t.eta),
      }));
    },
    pause: (hash) => act('stop', { hashes: hash }, 'pause'),
    resume: (hash) => act('start', { hashes: hash }, 'resume'),
    remove: (hash, deleteFiles) => act('delete', { hashes: hash, deleteFiles: String(deleteFiles) }),
  };
}

// ---- Transmission -----------------------------------------------------------------

const FIELDS = ['hash_string', 'name', 'status', 'percent_done', 'size_when_done', 'rate_download', 'left_until_done', 'metadata_percent_complete', 'error', 'error_string', 'rate_upload', 'eta', 'tracker_stats'];

/** Of several trackers, the one that knows the most: they count the same people. */
const most = (trackers: unknown, key: string) =>
  (Array.isArray(trackers) ? trackers : []).reduce<number | undefined>((best, one) => { const n = count(one?.[key]); return n === undefined ? best : Math.max(best ?? 0, n); }, undefined);

const kebab = (key: string) => key.replace(/_/g, '-');
const camel = (key: string) => key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
/** An answer from before 4.1 (torrent-added, hashString), with the names it has since. */
function snake(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snake);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key.replace(/-/g, '_').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), snake(v)]));
}

function transmissionState(t: Record<string, unknown>): TorrentState {
  // 1 and 2 are the tracker's words, and the download goes on; 3 is the app's own trouble (a full disk).
  if (t.error === 3) return 'error';
  const whole = t.left_until_done === 0 && t.metadata_percent_complete !== 0;
  switch (t.status) {
    case 0:
      return whole ? 'done' : 'paused';
    case 1:
    case 2:
      return 'checking';
    case 4:
      return Number(t.metadata_percent_complete ?? 1) < 1 ? 'waiting' : 'downloading';
    case 5:
    case 6:
      return 'seeding';
    default:
      return 'waiting';
  }
}

export function transmission(login: TorrentLogin, fetch: Fetch): TorrentApp {
  let sessionId = '';
  /** Set once the app has asked for a login, so that one only goes to a Transmission. */
  let asked = false;
  /** 4.0 and before only know the older messages. */
  let old = false;
  const basic = () => `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`${login.username}:${login.password}`)))}`;

  async function post(body: string): Promise<Response> {
    // A login, then a session id, may each be asked for once.
    for (let turn = 0; turn < 3; turn++) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Transmission-Session-Id': sessionId };
      const sent = asked;
      if (sent) headers.Authorization = basic();
      const res = await request(fetch, login.address, { method: 'POST', headers, body, credentials: 'omit' });
      const id = res.headers.get('X-Transmission-Session-Id');
      if (res.status === 409 && id) sessionId = id;
      else if (res.status === 401 && !sent) {
        if (!/transmission/i.test(res.headers.get('WWW-Authenticate') ?? '')) throw new TorrentError('notTheApp');
        if (!login.username && !login.password) throw new TorrentError('password');
        asked = true;
      } else return res;
    }
    throw new TorrentError('failed');
  }

  async function rpc(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const fields = params.fields as string[] | undefined;
    const body = old
      ? { method: kebab(method), arguments: { ...Object.fromEntries(Object.entries(params).map(([k, v]) => [kebab(k), v])), ...(fields && { fields: fields.map(camel) }) } }
      : { jsonrpc: '2.0', id: 1, method, params };
    const res = await post(JSON.stringify(body));
    if (res.status === 401) throw new TorrentError('password');
    // 403: this computer isn't on its list, or it has had too many wrong passwords; 421: the name in the address isn't.
    if (res.status === 403 || res.status === 421) throw new TorrentError('address');
    const answer = res.ok ? ((await res.json().catch(() => undefined)) as Record<string, any> | undefined) : undefined;
    if (!answer || typeof answer !== 'object') throw new TorrentError('notTheApp');
    if (answer.jsonrpc) {
      if (answer.error) throw new TorrentError('failed', String(answer.error.data?.error_string || answer.error.message || ''));
      return (answer.result ?? {}) as Record<string, unknown>;
    }
    if (typeof answer.result !== 'string') throw new TorrentError('notTheApp');
    if (!old) {
      old = true;
      return rpc(method, params);
    }
    if (answer.result !== 'success') throw new TorrentError('failed', answer.result);
    return snake(answer.arguments ?? {}) as Record<string, unknown>;
  }

  return {
    folder: async () => String((await rpc('session_get', { fields: ['download_dir'] })).download_dir ?? ''),
    async add(torrent, folder) {
      const source = 'magnet' in torrent ? { filename: torrent.magnet } : { metainfo: base64(torrent.file) };
      const added = await rpc('torrent_add', { ...source, ...(folder && { download_dir: folder }) });
      const it = (added.torrent_added ?? added.torrent_duplicate) as { hash_string?: string } | undefined;
      return it?.hash_string?.toLowerCase();
    },
    async list(hashes) {
      const { torrents } = await rpc('torrent_get', { ids: hashes, fields: FIELDS });
      if (!Array.isArray(torrents)) throw new TorrentError('failed');
      return (torrents as Array<Record<string, unknown>>).map((t) => ({
        hash: String(t.hash_string).toLowerCase(),
        name: String(t.name ?? ''),
        state: transmissionState(t),
        progress: share(t.percent_done),
        size: number(t.size_when_done),
        speed: number(t.rate_download),
        up: number(t.rate_upload),
        // It doesn't say which of those it is connected to have all of it.
        seeders: { all: most(t.tracker_stats, 'seeder_count') },
        leechers: { all: most(t.tracker_stats, 'leecher_count') },
        left: seconds(t.eta),
      }));
    },
    pause: async (hash) => void (await rpc('torrent_stop', { ids: [hash] })),
    resume: async (hash) => void (await rpc('torrent_start', { ids: [hash] })),
    remove: async (hash, deleteFiles) => void (await rpc('torrent_remove', { ids: [hash], delete_local_data: deleteFiles })),
  };
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
