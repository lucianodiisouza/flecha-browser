/**
 * "Debrid" services: a subscription that fetches a link or a torrent on its own servers, then
 * serves it as an ordinary download. One small adapter each, behind one interface, written from
 * their official documentation, read on 24 December 2026:
 * - Real-Debrid: https://api.real-debrid.com/
 * - AllDebrid: https://docs.alldebrid.com/
 * - Premiumize: https://www.premiumize.me/api
 * - Debrid-Link: https://debrid-link.com/api_doc/v2/introduction
 * - TorBox: https://api.torbox.app/openapi.json
 *
 * The modules there are for these on npm were left out: thin wrappers with a handful of users
 * that need Node's file system, and TorBox's own is 43 KB for the five calls made here.
 *
 * What a service answers (names, links) is as untrusted as a page: names are shown as text, and
 * only http(s) links are downloaded.
 */
import { plainText } from './torrents';

export type DebridId = 'real-debrid' | 'alldebrid' | 'premiumize' | 'debrid-link' | 'torbox';

/** `keyPage`: where the service shows a person their own API key. */
export const DEBRIDS: Record<DebridId, { name: string; keyPage: string }> = {
  'real-debrid': { name: 'Real-Debrid', keyPage: 'https://real-debrid.com/apitoken' },
  alldebrid: { name: 'AllDebrid', keyPage: 'https://alldebrid.com/apikeys' },
  premiumize: { name: 'Premiumize', keyPage: 'https://www.premiumize.me/account' },
  'debrid-link': { name: 'Debrid-Link', keyPage: 'https://debrid-link.com/webapp/apikey' },
  torbox: { name: 'TorBox', keyPage: 'https://torbox.app/settings' },
};

export const isDebrid = (id: unknown): id is DebridId => typeof id === 'string' && Object.hasOwn(DEBRIDS, id);

/** Why a service didn't do what was asked; debridText puts each into words. */
export type DebridProblem =
  /** The key is wrong, or no longer valid. */
  | 'key'
  /** The subscription has run out, or doesn't cover this. */
  | 'premium'
  | 'account'
  /** It doesn't take links from this site. */
  | 'host'
  /** The site itself is down, or the service's servers for it are. */
  | 'hostDown'
  | 'limit'
  | 'gone'
  | 'password'
  | 'refused'
  | 'badTorrent'
  | 'tooBig'
  | 'address'
  | 'offline'
  | 'failed';

export class DebridError extends Error {
  problem: DebridProblem;
  /** `detail` is the service's own words, for what has none here. */
  constructor(problem: DebridProblem, detail = '') {
    super(detail || problem);
    this.problem = problem;
  }
}

export function debridText(id: DebridId, err: unknown, link?: string): string {
  const { name } = DEBRIDS[id];
  const site = link && /^https?:/i.test(link) ? new URL(link).hostname.replace(/^www\./, '') : 'this site';
  switch (err instanceof DebridError ? err.problem : 'failed') {
    case 'key':
      return `${name} refused the API key.`;
    case 'premium':
      return `Your ${name} subscription has expired, or doesn’t include this.`;
    case 'account':
      return `${name} has locked your account, or is waiting for you to confirm it. Sign in on its site to see why.`;
    case 'host':
      return `${name} doesn’t take links from ${site}.`;
    case 'hostDown':
      return `${name} can’t reach ${site} right now. Try again later.`;
    case 'limit':
      return `You have reached a limit of your ${name} account. Try again later.`;
    case 'gone':
      return 'The file is no longer there.';
    case 'password':
      return 'This link needs a password, which Flecha can’t give.';
    case 'refused':
      return `${name} refuses this file.`;
    case 'badTorrent':
      return `${name} can’t read this torrent, or nobody shares it any more.`;
    case 'tooBig':
      return `This is bigger than ${name} takes.`;
    case 'address':
      return `${name} refuses the network you are on, as some do with VPNs.`;
    case 'offline':
      return `${name} can’t be reached. Check your connection.`;
    default:
      return err instanceof DebridError && err.message !== err.problem ? `${name}: ${plainText(err.message)}` : `${name} couldn’t do that.`;
  }
}

export interface DebridFile {
  name: string;
  /** In bytes; 0 when it isn't said. */
  size: number;
  url: string;
}

export interface DebridProgress {
  state: 'working' | 'ready' | 'error';
  /** 0 to 1. */
  progress: number;
  name?: string;
  size?: number;
  /** Bytes per second. */
  speed?: number;
  problem?: DebridProblem;
}

/** Files that are ready, or the id of what the service has to fetch first. */
export type DebridAnswer = { files: DebridFile[] } | { job: string };

export interface DebridService {
  /** Whether the subscription is running; fails when the key is wrong. */
  account(): Promise<{ premium: boolean }>;
  /** Whether it takes links from this link's site, by its own list. */
  takes(link: string): Promise<boolean>;
  link(link: string): Promise<DebridAnswer>;
  magnet(link: string): Promise<DebridAnswer>;
  progress(job: string): Promise<DebridProgress>;
  /** What a finished job made. */
  files(job: string): Promise<DebridFile[]>;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Json = Record<string, any>;

const TIMEOUT = 20_000;

/** The JSON of an answer, whatever its status. The key goes to the service's own address and is never redirected elsewhere. */
async function ask(fetch: Fetch, url: string, key: string | undefined, init: RequestInit = {}): Promise<{ status: number; json: any }> {
  let res: Response;
  try {
    const headers = { ...(key && { Authorization: `Bearer ${key}` }), ...(init.headers as Record<string, string> | undefined) };
    res = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT), ...init, headers, redirect: 'manual' });
  } catch {
    throw new DebridError('offline');
  }
  // None of them sends its callers elsewhere: this is a network's own sign-in page, or worse.
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw new DebridError('offline');
  const json = await res.json().catch(() => undefined);
  if (res.status === 429 && !json) throw new DebridError('limit');
  if (res.status >= 500 && !json) throw new DebridError('offline');
  return { status: res.status, json };
}

const form = (fields: Record<string, string>): RequestInit => ({ method: 'POST', body: new URLSearchParams(fields) });
const number = (value: unknown) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
const share = (value: unknown) => Math.min(1, number(value));
const lastPart = (path: unknown) => String(path ?? '').split('/').filter(Boolean).pop() ?? '';

/** One file, if its link is one a browser may download. */
function file(name: unknown, size: unknown, url: unknown): DebridFile[] {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return [];
  return [{ name: plainText(typeof name === 'string' ? name : '') || plainText(lastPart(new URL(url).pathname)), size: number(size), url }];
}

/** Whether the link is on one of the sites, or a subdomain of one. */
export function onSite(link: string, domains: unknown): boolean {
  let host: string;
  try {
    host = new URL(link).hostname.toLowerCase();
  } catch {
    return false;
  }
  return Array.isArray(domains) && domains.some((d) => typeof d === 'string' && d.includes('.') && (host === d.toLowerCase() || host.endsWith(`.${d.toLowerCase()}`)));
}

/** Asks for a list once, and again after an hour. */
function remembered<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: { at: number; value: Promise<T> } | undefined;
  return () => {
    if (kept && Date.now() - kept.at < 3_600_000) return kept.value;
    const value = load();
    kept = { at: Date.now(), value };
    value.catch(() => (kept = undefined));
    return value;
  };
}

// ---- Real-Debrid --------------------------------------------------------------------

/** From "List of numeric error codes", at the end of its documentation. */
const REAL_DEBRID: Record<number, DebridProblem> = {
  5: 'limit', 6: 'hostDown', 7: 'gone', 8: 'key', 9: 'premium', 14: 'account', 15: 'account', 16: 'host', 17: 'hostDown', 18: 'limit', 19: 'hostDown', 20: 'premium',
  21: 'limit', 22: 'address', 23: 'limit', 24: 'gone', 28: 'refused', 29: 'tooBig', 30: 'badTorrent', 34: 'limit', 35: 'refused', 36: 'limit',
};

function realDebrid(key: string, fetch: Fetch): DebridService {
  const api = async (path: string, init?: RequestInit, open = false): Promise<any> => {
    const { status, json } = await ask(fetch, `https://api.real-debrid.com/rest/1.0/${path}`, open ? undefined : key, init);
    if (status < 400) return json;
    throw new DebridError(REAL_DEBRID[json?.error_code] ?? (status === 401 ? 'key' : status === 403 ? 'premium' : status === 429 ? 'limit' : 'failed'), String(json?.error ?? ''));
  };
  const domains = remembered(() => api('hosts/domains', undefined, true));
  const unrestrict = async (link: string) => {
    const made = await api('unrestrict/link', form({ link }));
    return file(made?.filename, made?.filesize, made?.download);
  };
  // Shown as a list of one in the documentation.
  const info = async (id: string): Promise<Json> => [await api(`torrents/info/${encodeURIComponent(id)}`)].flat()[0] ?? {};
  return {
    account: async () => ({ premium: (await api('user'))?.type === 'premium' }),
    takes: async (link) => onSite(link, await domains()),
    link: async (link) => ({ files: await unrestrict(link) }),
    magnet: async (link) => ({ job: String((await api('torrents/addMagnet', form({ magnet: link })))?.id) }),
    async progress(job) {
      const t = await info(job);
      // It asks which files once it has read the magnet link: all of them.
      if (t.status === 'waiting_files_selection') await api(`torrents/selectFiles/${encodeURIComponent(job)}`, form({ files: 'all' }));
      const problem = ({ magnet_error: 'badTorrent', error: 'failed', virus: 'refused', dead: 'badTorrent' } as Record<string, DebridProblem>)[t.status];
      return {
        state: problem ? 'error' : t.status === 'downloaded' ? 'ready' : 'working',
        problem,
        progress: share(number(t.progress) / 100),
        name: plainText(t.filename),
        size: number(t.bytes),
        speed: number(t.speed),
      };
    },
    async files(job) {
      const files: DebridFile[] = [];
      for (const link of (await info(job)).links ?? []) files.push(...(await unrestrict(String(link))));
      return files;
    },
  };
}

// ---- AllDebrid -----------------------------------------------------------------------

/** From its lists of errors, by what the codes have in common. */
function allDebridProblem(code: string): DebridProblem {
  if (/^AUTH_USER_BANNED$/.test(code)) return 'account';
  if (/^AUTH_BLOCKED$|NO_SERVER$/.test(code)) return 'address';
  if (/^AUTH_/.test(code)) return 'key';
  if (/MUST_BE_PREMIUM$|^FREE_TRIAL_LIMIT/.test(code)) return 'premium';
  if (/^LINK_(HOST_)?NOT_SUPPORTED$/.test(code)) return 'host';
  if (/^LINK_(HOST_UNAVAILABLE|HOST_FULL|TEMPORARY_UNAVAILABLE)$/.test(code)) return 'hostDown';
  if (/LIMIT_REACHED$|TOO_MANY/.test(code)) return 'limit';
  if (code === 'LINK_DOWN') return 'gone';
  if (code === 'LINK_PASS_PROTECTED') return 'password';
  if (/^MAGNET_(INVALID_URI|NO_URI|CANT_BOOTSTRAP|PROCESSING_FAILED)$/.test(code)) return 'badTorrent';
  if (/TOO_(LARGE|BIG)$/.test(code)) return 'tooBig';
  return 'failed';
}

function allDebrid(key: string, fetch: Fetch): DebridService {
  const fail = (error: Json | undefined) => new DebridError(allDebridProblem(String(error?.code ?? '')), String(error?.message ?? ''));
  const api = async (path: string, init?: RequestInit, open = false): Promise<Json> => {
    const { status, json } = await ask(fetch, `https://api.alldebrid.com/${path}`, open ? undefined : key, init);
    if (json?.status === 'success') return json.data ?? {};
    throw status === 429 ? new DebridError('limit') : fail(json?.error);
  };
  const domains = remembered(() => api('v4/hosts/domains', undefined, true));
  /** A link it needs time for has an id to ask again with. */
  const made = (data: Json): DebridAnswer => (data.delayed ? { job: `link:${data.delayed}` } : { files: file(data.filename, data.filesize, data.link) });
  async function unlock(link: string): Promise<DebridAnswer> {
    const data = await api('v4/link/unlock', form({ link }));
    if (data.link || data.delayed || !data.streams?.length) return made(data);
    // A video in several qualities: the best.
    const best = [...data.streams].sort((a: Json, b: Json) => number(b.quality) - number(a.quality))[0];
    return made(await api('v4/link/streaming', form({ id: String(data.id), stream: String(best.id) })));
  }
  /** The files (name `n`, size `s`, link `l`) in a magnet's tree of folders (`e`). */
  const leaves = (nodes: Json[]): Json[] => nodes.flatMap((n) => (Array.isArray(n?.e) ? leaves(n.e) : typeof n?.l === 'string' ? [n] : []));
  const status = async (id: string): Promise<Json> => [(await api('v4.1/magnet/status', form({ id }))).magnets].flat()[0] ?? {};
  return {
    account: async () => ({ premium: !!(await api('v4/user')).user?.isPremium }),
    async takes(link) {
      const { hosts, streams } = await domains();
      return onSite(link, [hosts, streams].flat());
    },
    link: unlock,
    async magnet(link) {
      const [magnet] = (await api('v4/magnet/upload', form({ 'magnets[]': link }))).magnets ?? [];
      if (magnet?.id === undefined) throw fail(magnet?.error);
      return { job: `magnet:${magnet.id}` };
    },
    async progress(job) {
      const [kind, id] = job.split(':');
      if (kind === 'link') {
        const { status: code } = await api('v4/link/delayed', form({ id }));
        return { state: code === 2 ? 'ready' : code === 3 ? 'error' : 'working', progress: 0 };
      }
      const t = await status(id);
      const code = number(t.statusCode);
      return {
        state: code > 4 ? 'error' : code === 4 ? 'ready' : 'working',
        problem: code > 4 ? (code === 8 ? 'tooBig' : [7, 10, 14, 15].includes(code) ? 'badTorrent' : 'failed') : undefined,
        progress: code === 4 ? 1 : t.size ? share(number(t.downloaded) / t.size) : 0,
        name: plainText(t.filename),
        size: number(t.size),
        speed: number(t.downloadSpeed),
      };
    },
    async files(job) {
      const [kind, id] = job.split(':');
      if (kind === 'link') return file('', 0, (await api('v4/link/delayed', form({ id }))).link);
      const files: DebridFile[] = [];
      const [magnet] = (await api('v4/magnet/files', form({ 'id[]': id }))).magnets ?? [];
      for (const leaf of leaves(magnet?.files ?? [])) {
        // Links of its own, to unlock like any other; its documentation also calls them download links, so one it won't unlock is taken as it is.
        const answer = await unlock(leaf.l).catch((err) => {
          if (err instanceof DebridError && err.problem === 'host') return { files: file(leaf.n, leaf.s, leaf.l) };
          throw err;
        });
        if ('files' in answer) files.push(...answer.files);
      }
      return files;
    },
  };
}

// ---- Premiumize ------------------------------------------------------------------------

const PREMIUMIZE: Record<string, DebridProblem> = {
  service_down: 'hostDown', service_limit_reached: 'limit', account_limit_reached: 'limit', rate_limit_reached: 'limit', service_unsupported: 'host', not_found: 'gone', authentication_failed: 'key', permission_denied: 'account',
};

function premiumize(key: string, fetch: Fetch): DebridService {
  const api = async (path: string, init?: RequestInit): Promise<Json> => {
    const { json } = await ask(fetch, `https://www.premiumize.me/api/${path}`, key, init);
    if (json?.status === 'success') return json;
    throw new DebridError(PREMIUMIZE[json?.code] ?? 'failed', String(json?.message ?? ''));
  };
  /** Its own patterns for the services it gives direct links for. */
  const patterns = remembered(async () => {
    const list = await api('services/list');
    return ((list.directdl ?? []) as string[]).flatMap((name) => {
      return ((list.regexpatterns?.[name] ?? []) as string[]).flatMap((pattern) => {
        try {
          return [new RegExp(pattern, 'i')];
        } catch {
          return [];
        }
      });
    });
  });
  const transfer = async (id: string) => ((await api('transfer/list')).transfers as Json[] | undefined)?.find((t) => String(t.id) === id);
  const inFolder = async (id: string, depth = 0): Promise<DebridFile[]> => {
    const files: DebridFile[] = [];
    for (const item of ((await api(`folder/list?id=${encodeURIComponent(id)}`)).content ?? []) as Json[]) {
      if (item.type === 'folder' && depth < 5) files.push(...(await inFolder(String(item.id), depth + 1)));
      else files.push(...file(item.name, item.size, item.link));
    }
    return files;
  };
  return {
    account: async () => ({ premium: number((await api('account/info')).premium_until) * 1000 > Date.now() }),
    takes: async (link) => (await patterns()).some((pattern) => pattern.test(link)),
    link: async (link) => ({ files: (((await api('transfer/directdl', form({ src: link }))).content ?? []) as Json[]).flatMap((f) => file(lastPart(f.path), f.size, f.link)) }),
    magnet: async (link) => ({ job: String((await api('transfer/create', form({ src: link }))).id) }),
    async progress(job) {
      const t = await transfer(job);
      if (!t) return { state: 'error', problem: 'gone', progress: 0 };
      const done = t.status === 'finished' || t.status === 'seeding';
      return { state: t.status === 'error' ? 'error' : done ? 'ready' : 'working', problem: t.status === 'error' ? 'badTorrent' : undefined, progress: share(t.progress), name: plainText(t.name) };
    },
    async files(job) {
      const t = await transfer(job);
      if (!t?.file_id) return t?.folder_id ? inFolder(String(t.folder_id)) : [];
      const item = await api(`item/details?id=${encodeURIComponent(t.file_id)}`);
      return file(item.name, item.size, item.link);
    },
  };
}

// ---- Debrid-Link -------------------------------------------------------------------------

const DEBRID_LINK: Record<string, DebridProblem> = {
  badToken: 'key', access_denied: 'key', expired_token: 'key', unverifiedEmail: 'account', floodDetected: 'limit', freeServerOverload: 'premium', infringingFile: 'refused', hostNotValid: 'host', badFileUrl: 'host',
  fileNotFound: 'gone', fileNotAvailable: 'hostDown', badFilePassword: 'password', notFreeHost: 'premium', maintenanceHost: 'hostDown', maxLink: 'limit', maxLinkHost: 'limit', maxData: 'limit', maxDataHost: 'limit',
  notDebrid: 'hostDown', notAddTorrent: 'badTorrent', torrentTooBig: 'tooBig', maxTorrent: 'limit', maxTransfer: 'limit', badTorrentFile: 'badTorrent',
};

function debridLink(key: string, fetch: Fetch): DebridService {
  const api = async (path: string, body?: Json, open = false): Promise<any> => {
    const init = body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const { status, json } = await ask(fetch, `https://debrid-link.com/api/v2/${path}`, open ? undefined : key, init);
    if (json?.success) return json.value;
    throw new DebridError(DEBRID_LINK[json?.error] ?? (status === 401 ? 'key' : 'failed'), String(json?.error ?? ''));
  };
  const hosts = remembered(() => api('downloader/hosts?keys=name,type,domains', undefined, true));
  const torrent = async (id: string): Promise<Json | undefined> => (await api(`seedbox/list?ids=${encodeURIComponent(id)}`))?.[0];
  return {
    account: async () => ({ premium: number((await api('account/infos'))?.accountType) > 0 }),
    takes: async (link) => onSite(link, ((await hosts()) as Json[]).flatMap((h) => h.domains ?? [])),
    // A folder's link gives several files.
    link: async (link) => ({ files: ([await api('downloader/add', { url: link })].flat() as Json[]).flatMap((f) => file(f?.name, f?.size, f?.downloadUrl)) }),
    magnet: async (link) => ({ job: String((await api('seedbox/add', { url: link }))?.id) }),
    async progress(job) {
      const t = await torrent(job);
      if (!t) return { state: 'error', problem: 'gone', progress: 0 };
      const done = number(t.downloadPercent) >= 100 && (t.files as Json[] | undefined)?.every((f) => number(f.downloadPercent) >= 100);
      return { state: done ? 'ready' : 'working', progress: share(number(t.downloadPercent) / 100), name: plainText(t.name), size: number(t.totalSize), speed: number(t.downloadSpeed) };
    },
    files: async (job) => ((await torrent(job))?.files ?? []).flatMap((f: Json) => file(f.name, f.size, f.downloadUrl)),
  };
}

// ---- TorBox -------------------------------------------------------------------------------

const TORBOX: Record<string, DebridProblem> = {
  NO_AUTH: 'key', BAD_TOKEN: 'key', AUTH_ERROR: 'key', PLAN_RESTRICTED_FEATURE: 'premium', UPGRADE_REQUIRED: 'premium', UNSUPPORTED_SITE: 'host', URL_NOT_ALLOWED: 'host', LINK_OFFLINE: 'gone', ITEM_NOT_FOUND: 'gone', TEMPORARILY_DISABLED: 'hostDown',
  DOWNLOAD_SERVER_OFFLINE: 'hostDown', NO_SERVERS_AVAILABLE_ERROR: 'hostDown', DOWNLOAD_TOO_LARGE: 'tooBig', BOZO_TORRENT: 'badTorrent', DOWNLOAD_METADATA_ERROR: 'badTorrent', RATE_LIMIT_EXCEEDED: 'limit', MONTHLY_LIMIT: 'limit', COOLDOWN_LIMIT: 'limit',
  ACTIVE_LIMIT: 'limit', DOWNLOAD_LIMIT_REACHED: 'limit', DAILY_BANDWIDTH_LIMIT_EXCEEDED: 'limit', AIRLOCK_LIMIT_REACHED: 'limit',
};

function torbox(key: string, fetch: Fetch): DebridService {
  const api = async (path: string, init?: RequestInit): Promise<any> => {
    const { json } = await ask(fetch, `https://api.torbox.app/v1/api/${path}`, key, init);
    // An item that isn't there answers "success", with an error and no data.
    if (json?.success && !json.error) return json.data;
    throw new DebridError(TORBOX[json?.error] ?? 'failed', String(json?.detail ?? ''));
  };
  const hosters = remembered(() => api('webdl/hosters'));
  /** A job is `torrents:12` or `webdl:12`, after the two halves of its API. */
  const item = async (job: string): Promise<Json> => {
    const [half, id] = job.split(':');
    return (await api(`${half}/myitem?id=${Number(id)}&bypass_cache=true`)) ?? {};
  };
  return {
    account: async () => ({ premium: number((await api('user/me'))?.plan) > 0 }),
    takes: async (link) => onSite(link, ((await hosters()) as Json[]).flatMap((h) => h.domains ?? [])),
    link: async (link) => ({ job: `webdl:${(await api('webdl/createwebdownload', form({ link })))?.webdownload_id}` }),
    async magnet(link) {
      const body = new FormData();
      body.set('magnet', link);
      const made = await api('torrents/createtorrent', { method: 'POST', body });
      // Out of slots, it puts it in a queue of its own instead of starting it.
      if (made?.torrent_id === undefined) throw new DebridError('limit');
      return { job: `torrents:${made.torrent_id}` };
    },
    async progress(job) {
      const t = await item(job);
      const problem = /fail|error|missing|expired/i.test(String(t.download_state)) ? (job.startsWith('webdl') ? 'gone' : 'badTorrent') : undefined;
      const ready = !!t.download_finished && !!t.download_present;
      return { state: ready ? 'ready' : problem ? 'error' : 'working', problem: ready ? undefined : problem, progress: share(t.progress), name: plainText(t.name), size: number(t.size), speed: number(t.download_speed) };
    },
    async files(job) {
      const [half, id] = job.split(':');
      const files: DebridFile[] = [];
      for (const f of ((await item(job)).files ?? []) as Json[]) {
        // This one call wants the key in the address, by its documentation.
        const query = new URLSearchParams({ token: key, [half === 'webdl' ? 'web_id' : 'torrent_id']: id, file_id: String(f.id) });
        files.push(...file(f.short_name || lastPart(f.name), f.size, await api(`${half}/requestdl?${query}`)));
      }
      return files;
    },
  };
}

const MAKERS: Record<DebridId, (key: string, fetch: Fetch) => DebridService> = { 'real-debrid': realDebrid, alldebrid: allDebrid, premiumize, 'debrid-link': debridLink, torbox };

export const debridService = (id: DebridId, key: string, fetch: Fetch) => MAKERS[id](key, fetch);

/** A name the disk takes, in a folder named after the torrent when there are several files. */
export function savedName(name: string, folder?: string): string {
  const safe = (text: string) => plainText(text, 150).replace(/[\\/:*?"<>|~]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '');
  return [folder && safe(folder), safe(name) || 'download'].filter(Boolean).join('/');
}
