/**
 * The open add-on protocol the Watch page reads films and series with, as documented in
 * github.com/Stremio/stremio-addon-sdk (docs/protocol.md): an add-on is an address ending in
 * /manifest.json, and answers /{resource}/{type}/{id}.json with catalogs, details, streams and
 * subtitles. Here: addresses, which add-on to ask for what, and reading the answers.
 *
 * An add-on is a stranger. Whatever it answers is read field by field into plain, short values:
 * text stays text, and an address is kept only if it is http(s).
 *
 * Left out on purpose: the `addon_catalog` resource (add-ons that list other add-ons), and the
 * `player` and `library` ones, which would tell an add-on what is being watched, and when.
 */

export interface Extra {
  name: string;
  required: boolean;
  options: string[];
}

export interface Catalog {
  type: string;
  id: string;
  name: string;
  extra: Extra[];
}

export interface Resource {
  name: string;
  types: string[];
  /** Unset: every id. */
  idPrefixes?: string[];
}

export interface Manifest {
  id: string;
  name: string;
  version: string;
  description: string;
  logo?: string;
  types: string[];
  resources: Resource[];
  catalogs: Catalog[];
  adult?: boolean;
  p2p?: boolean;
  configurable?: boolean;
  configurationRequired?: boolean;
}

/** An add-on somebody added: its address is what tells it apart. */
export interface Addon {
  url: string;
  manifest: Manifest;
  enabled: boolean;
  /** When its manifest was last read. */
  checked: number;
}

export type PosterShape = 'poster' | 'square' | 'landscape';

/** A title in a catalog. */
export interface Preview {
  id: string;
  type: string;
  name: string;
  poster?: string;
  shape: PosterShape;
  year?: string;
}

export interface Video {
  id: string;
  title: string;
  season?: number;
  episode?: number;
  /** When it came out, or will (ms). */
  released?: number;
  thumbnail?: string;
  overview?: string;
  /** Its streams, when the add-on gives them with the title: nobody else is asked then. */
  streams?: Stream[];
}

/** A title's own page. */
export interface Details extends Preview {
  background?: string;
  description?: string;
  runtime?: string;
  rating?: string;
  genres: string[];
  directors: string[];
  cast: string[];
  /** A film has none: its own id is the video's. */
  videos: Video[];
  live: boolean;
  defaultVideoId?: string;
  /** On YouTube. */
  trailer?: string;
}

export interface Subtitle {
  id: string;
  url: string;
  lang: string;
  label?: string;
}

export type Stream = {
  name: string;
  description: string;
  subtitles: Subtitle[];
  /** Streams of the same nature, from one episode to the next. */
  group?: string;
  filename?: string;
  videoHash?: string;
  videoSize?: number;
} & (
  | { kind: 'url'; url: string }
  | { kind: 'youtube'; url: string }
  | { kind: 'external'; url: string }
  /** A page of Watch itself: a title another title points to. */
  | { kind: 'title'; type: string; id: string; videoId?: string }
  | { kind: 'torrent'; magnet: string }
  | { kind: 'unsupported' }
);

/** Longest list read from one answer, and longest texts. */
const MAX = { metas: 500, videos: 5000, streams: 300, subtitles: 300, catalogs: 100, options: 300, name: 300, text: 4000, id: 500, url: 4096 };

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);
/** A text or a number, without control characters, cut to size; undefined when there is nothing in it. */
function text(value: unknown, max = MAX.name): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const clean = String(value)
    .slice(0, max)
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .trim();
  return clean || undefined;
}
const texts = (value: unknown, max = 30) => list(typeof value === 'string' ? value.split(',') : value, max).flatMap((v) => text(v) ?? []);
/** An id goes back to the add-on as it came, so one that is too long is no id. */
const ident = (value: unknown) => (typeof value === 'string' && value.length > 0 && value.length <= MAX.id ? value : undefined);
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const isTrue = (value: unknown) => value === true || value === 'true';
const time = (value: unknown) => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? undefined : ms;
};

// ---- addresses ----------------------------------------------------------------

/** This computer itself. */
const isLoopback = (host: string) => host === 'localhost' || host.endsWith('.localhost') || /^127(\.\d+){3}$/.test(host) || host === '[::1]';

/** This computer or its network, by the look of the name: nothing a stranger's page should fetch from by itself. */
export function isLocalHost(host: string): boolean {
  return isLoopback(host) || !/[.:]/.test(host) || /\.(local|lan|internal|home\.arpa)$/.test(host) || /^(0|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\./.test(host) || /^\[(::|f[cde])/.test(host);
}

/** An address an add-on gave, if it is a web one: never javascript:, file: or one of Flecha's own pages. */
export function webUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX.url) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** The same for what loads without a click (posters, subtitles): an add-on elsewhere doesn't get to call this network's devices. */
function loadedUrl(value: unknown, local: boolean): string | undefined {
  const url = webUrl(value);
  return url && (local || !isLocalHost(new URL(url).hostname)) ? url : undefined;
}

/** An add-on on this computer or its network may point there. */
const isLocalAddon = (addonUrl: string) => isLocalHost(new URL(addonUrl).hostname);

/** Whether an add-on can be read from there: https, or this computer. */
export function allowedAddonUrl(address: string): boolean {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname));
  } catch {
    return false;
  }
}

/**
 * The address of an add-on's manifest from what was typed or pasted: https://…/manifest.json,
 * stremio://…, or the same without its scheme or its end. Undefined if it is no such address.
 */
export function addonAddress(input: string): string | undefined {
  let typed = input.trim();
  if (!typed || /\s/.test(typed)) return undefined;
  typed = typed.replace(/^stremio:\/\//i, '//').replace(/^\/\//, '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(typed)) typed = `https://${typed}`;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (url.username || url.password || !url.hostname) return undefined;
  if (isLoopback(url.hostname)) {
    // Add-ons on this computer speak plain http, unless said otherwise.
    if (!/^https:/i.test(input.trim())) url.protocol = 'http:';
  } else if (!url.hostname.includes('.')) return undefined;
  else url.protocol = 'https:';
  url.hash = '';
  // Its settings page is a common thing to paste.
  if (!url.pathname.endsWith('/manifest.json')) url.pathname = `${url.pathname.replace(/\/(configure)?\/?$/, '')}/manifest.json`;
  return url.href;
}

/** Another page of the add-on: `/catalog/movie/top/genre=Drama.json` for `resource`, `path` and `extra`. */
export function resourceUrl(addonUrl: string, resource: string, path: string[], extra: Record<string, string | number | undefined> = {}): string {
  const url = new URL(addonUrl);
  const more = Object.entries(extra)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value!)}`)
    .join('&');
  const end = [resource, ...path.map(encodeURIComponent), ...(more ? [more] : [])].join('/');
  url.pathname = url.pathname.replace(/manifest\.json$/, `${end}.json`);
  return url.href;
}

/** The add-on's own settings page. */
export function configureUrl(addonUrl: string): string {
  const url = new URL(addonUrl);
  url.pathname = url.pathname.replace(/manifest\.json$/, 'configure');
  return url.href;
}

// ---- the manifest ---------------------------------------------------------------

function parseCatalog(value: unknown): Catalog[] {
  const c = record(value);
  const [type, id] = [ident(c.type), ident(c.id)];
  if (!type || !id) return [];
  const extra: Extra[] = [];
  const add = (name: string | undefined, required: boolean, options: string[]) => {
    if (name && !extra.some((e) => e.name === name)) extra.push({ name, required, options });
  };
  for (const e of list(c.extra, 30).map(record)) add(ident(e.name), isTrue(e.isRequired), texts(e.options, MAX.options));
  // The older way of saying it.
  const required = texts(c.extraRequired);
  for (const name of [...texts(c.extraSupported), ...required]) add(name, required.includes(name), name === 'genre' ? texts(c.genres, MAX.options) : []);
  return [{ type, id, name: text(c.name) ?? id, extra }];
}

/** An add-on's manifest; undefined when it isn't one. */
export function parseManifest(value: unknown, addonUrl: string): Manifest | undefined {
  const m = record(value);
  const [id, name] = [ident(m.id), text(m.name, 80)];
  if (!id || !name || !Array.isArray(m.resources)) return undefined;
  const types = texts(m.types);
  const prefixes = (v: unknown) => (Array.isArray(v) ? { idPrefixes: texts(v, 100) } : {});
  const resources = list(m.resources, 30).flatMap((r): Resource[] => {
    if (typeof r === 'string') return [{ name: r, types, ...prefixes(m.idPrefixes) }];
    const own = record(r);
    const resource = ident(own.name);
    return resource ? [{ name: resource, types: Array.isArray(own.types) ? texts(own.types) : types, ...prefixes(own.idPrefixes) }] : [];
  });
  const hints = record(m.behaviorHints);
  const logo = loadedUrl(m.logo, isLocalAddon(addonUrl));
  return {
    id,
    name,
    version: text(m.version, 40) ?? '',
    description: text(m.description, 600) ?? '',
    ...(logo && { logo }),
    types,
    resources,
    catalogs: list(m.catalogs, MAX.catalogs).flatMap(parseCatalog),
    ...(isTrue(hints.adult) && { adult: true }),
    ...(isTrue(hints.p2p) && { p2p: true }),
    ...(isTrue(hints.configurable) && { configurable: true }),
    ...(isTrue(hints.configurationRequired) && { configurationRequired: true }),
  };
}

// ---- which add-on to ask ----------------------------------------------------------

/** Whether an add-on says it answers this: by resource, type of title, and how its id begins. */
export function supports(manifest: Manifest, resource: string, type: string, id: string): boolean {
  if (resource === 'catalog') return manifest.catalogs.some((c) => c.type === type && c.id === id);
  return manifest.resources.some((r) => r.name === resource && r.types.includes(type) && (!r.idPrefixes || r.idPrefixes.some((p) => id.startsWith(p))));
}

/** The add-ons to ask, in the order they were added. */
export const addonsFor = (addons: Addon[], resource: string, type: string, id: string) => addons.filter((a) => a.enabled && supports(a.manifest, resource, type, id));

/** A catalog of an add-on, and what to ask it with. */
export interface CatalogRow {
  addon: Addon;
  catalog: Catalog;
  extra: Record<string, string>;
}

/** What a catalog can't be asked without, each at its first choice; undefined if one has no choices to pick from. */
function requiredExtra(catalog: Catalog, except?: string): Record<string, string> | undefined {
  const extra: Record<string, string> = {};
  for (const e of catalog.extra) {
    if (!e.required || e.name === except) continue;
    if (!e.options.length) return undefined;
    extra[e.name] = e.options[0];
  }
  return extra;
}

const rows = (addons: Addon[], extraOf: (catalog: Catalog) => Record<string, string> | undefined): CatalogRow[] =>
  addons
    .filter((a) => a.enabled)
    .flatMap((addon) =>
      addon.manifest.catalogs.flatMap((catalog) => {
        const extra = extraOf(catalog);
        return extra ? [{ addon, catalog, extra }] : [];
      }),
    );

/** The rows of the home page: every catalog that can be read without searching. */
export const homeRows = (addons: Addon[]) => rows(addons, (catalog) => requiredExtra(catalog));

/** The catalogs a search asks. */
export const searchRows = (addons: Addon[], search: string) =>
  rows(addons, (catalog) => {
    const extra = catalog.extra.some((e) => e.name === 'search') ? requiredExtra(catalog, 'search') : undefined;
    return extra && { ...extra, search };
  });

export const extraOf = (catalog: Catalog, name: string) => catalog.extra.find((e) => e.name === name);

// ---- the answers ---------------------------------------------------------------------

function parsePreview(value: unknown, local: boolean): Preview | undefined {
  const m = record(value);
  const [id, type, name] = [ident(m.id), ident(m.type), text(m.name)];
  if (!id || !type || !name) return undefined;
  const poster = loadedUrl(m.poster, local);
  const year = text(m.releaseInfo, 20) ?? text(m.year, 20);
  return { id, type, name, shape: m.posterShape === 'square' || m.posterShape === 'landscape' ? m.posterShape : 'poster', ...(poster && { poster }), ...(year && { year }) };
}

/** A catalog's titles, each once. */
export function parseCatalogAnswer(value: unknown, addonUrl: string): Preview[] {
  const local = isLocalAddon(addonUrl);
  const seen = new Set<string>();
  return list(record(value).metas, MAX.metas).flatMap((m) => {
    const preview = parsePreview(m, local);
    const key = `${preview?.type}/${preview?.id}`;
    if (!preview || seen.has(key)) return [];
    seen.add(key);
    return [preview];
  });
}

function parseVideo(value: unknown, local: boolean): Video[] {
  const v = record(value);
  const id = ident(v.id);
  if (!id) return [];
  const video: Video = { id, title: text(v.title) ?? text(v.name) ?? '' };
  const [season, episode] = [number(v.season), number(v.episode) ?? number(v.number)];
  if (season !== undefined) video.season = season;
  if (episode !== undefined) video.episode = episode;
  const released = time(v.released) ?? time(v.firstAired);
  if (released !== undefined) video.released = released;
  const thumbnail = loadedUrl(v.thumbnail, local);
  if (thumbnail) video.thumbnail = thumbnail;
  const overview = text(v.overview, 1000) ?? text(v.description, 1000);
  if (overview) video.overview = overview;
  if (Array.isArray(v.streams)) video.streams = parseStreams(v.streams, local);
  return [video];
}

/** A title's details; undefined when the add-on doesn't know it. */
export function parseMetaAnswer(value: unknown, addonUrl: string): Details | undefined {
  const local = isLocalAddon(addonUrl);
  const given = record(value).meta;
  const m = record(Array.isArray(given) ? given[0] : given);
  const preview = parsePreview(m, local);
  if (!preview) return undefined;
  const linked = (...categories: string[]) =>
    list(m.links, 200)
      .map(record)
      .flatMap((l) => (categories.includes(String(l.category).toLowerCase()) ? (text(l.name) ?? []) : []));
  const first = (...lists: string[][]) => lists.find((l) => l.length) ?? [];
  const hints = record(m.behaviorHints);
  const live = preview.type === 'tv' || isTrue(hints.isLive) || isTrue(hints.hasScheduledVideos);
  const details: Details = {
    ...preview,
    genres: first(texts(m.genres), texts(m.genre), linked('genre', 'genres')).slice(0, 6),
    directors: first(texts(m.director), linked('director', 'directors')).slice(0, 4),
    cast: first(texts(m.cast), linked('actor', 'cast')).slice(0, 8),
    // A live channel's videos are its programme: what plays is the channel.
    videos: live ? [] : list(m.videos, MAX.videos).flatMap((v) => parseVideo(v, local)),
    live,
  };
  const background = loadedUrl(m.background, local);
  if (background) details.background = background;
  for (const [key, given, max] of [['description', m.description, MAX.text], ['runtime', m.runtime, 40], ['rating', m.imdbRating, 5]] as const) {
    const value = text(given, max);
    if (value) details[key] = value;
  }
  const trailer = youtube(record(list(m.trailers, 1)[0]).source);
  if (trailer) details.trailer = trailer;
  const defaultVideoId = ident(hints.defaultVideoId);
  if (defaultVideoId) details.defaultVideoId = defaultVideoId;
  return details;
}

function parseSubtitles(value: unknown, local: boolean): Subtitle[] {
  return list(value, MAX.subtitles).flatMap((given, i) => {
    const s = record(given);
    const url = loadedUrl(s.url, local);
    if (!url) return [];
    const label = text(s.label, 80);
    return [{ id: ident(s.id) ?? String(i), url, lang: text(s.lang, 40) ?? '', ...(label && { label }) }];
  });
}

export const parseSubtitlesAnswer = (value: unknown, addonUrl: string) => parseSubtitles(record(value).subtitles, isLocalAddon(addonUrl));

const youtube = (id: unknown) => (typeof id === 'string' && /^[\w-]{6,20}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : undefined);

/** stremio:///detail/{type}/{id}/{video}: a title, wherever its details come from. */
function titleLink(value: unknown) {
  const found = typeof value === 'string' && value.length <= MAX.url && /^stremio:\/\/\/detail\/([^/?#]+)\/([^/?#]+)(?:\/([^/?#]+))?/.exec(value);
  if (!found) return undefined;
  try {
    const [type, id, videoId] = found.slice(1).map((part) => (part === undefined ? undefined : decodeURIComponent(part)));
    return { kind: 'title' as const, type: type!, id: id!, ...(videoId && { videoId }) };
  } catch {
    return undefined;
  }
}

/** A plain magnet link for a torrent's info hash; undefined when that is no info hash. */
export function magnetLink(infoHash: unknown, name: string | undefined, sources: unknown): string | undefined {
  if (typeof infoHash !== 'string' || !/^([0-9a-f]{40}|[a-z2-7]{32})$/i.test(infoHash)) return undefined;
  const trackers = texts(sources, 50).flatMap((source) => /^tracker:((?:udp|https?|wss?):\/\/\S+)$/.exec(source)?.[1] ?? []);
  return [`magnet:?xt=urn:btih:${infoHash.toLowerCase()}`, ...(name ? [`dn=${encodeURIComponent(name)}`] : []), ...trackers.map((t) => `tr=${encodeURIComponent(t)}`)].join('&');
}

function parseStream(value: unknown, local: boolean): Stream | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const s = record(value);
  const hints = record(s.behaviorHints);
  const [group, filename, videoHash, videoSize] = [text(hints.bingeGroup), text(hints.filename), text(hints.videoHash, 64), number(hints.videoSize)];
  const about = {
    name: text(s.name, 120) ?? '',
    description: text(s.description, 600) ?? text(s.title, 600) ?? '',
    subtitles: parseSubtitles(s.subtitles, local),
    ...(group && { group }),
    ...(filename && { filename }),
    ...(videoHash && { videoHash }),
    ...(videoSize !== undefined && { videoSize }),
  };
  const url = webUrl(s.url);
  if (url) return { ...about, kind: 'url', url };
  const clip = youtube(s.ytId);
  if (clip) return { ...about, kind: 'youtube', url: clip };
  const title = titleLink(s.externalUrl);
  if (title) return { ...about, ...title };
  const external = webUrl(s.externalUrl);
  if (external) return { ...about, kind: 'external', url: external };
  const magnet = magnetLink(s.infoHash, filename ?? about.name, s.sources);
  if (magnet) return { ...about, kind: 'torrent', magnet };
  return { ...about, kind: 'unsupported' };
}

/** Streams in the add-on's own order (best first, says the protocol). */
const parseStreams = (value: unknown, local: boolean) => list(value, MAX.streams).flatMap((s) => parseStream(s, local) ?? []);

export const parseStreamsAnswer = (value: unknown, addonUrl: string) => parseStreams(record(value).streams, isLocalAddon(addonUrl));

/** What subtitle add-ons are told about a file, to find the ones that fit it. */
export const subtitleExtra = (stream: Stream | undefined) => ({ videoHash: stream?.videoHash, videoSize: stream?.videoSize, filename: stream?.filename });

// ---- reading an answer -----------------------------------------------------------------

/** A response's bytes, or an error past `limit` of them: whatever is left isn't downloaded. */
export async function readBounded(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      void reader.cancel().catch(() => undefined);
      throw new Error('The answer is too big');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}
