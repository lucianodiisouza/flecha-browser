/**
 * The Watch page (watch.html): films and series from the add-ons somebody added by address, in
 * the open protocol of lib/addonProtocol.ts. Flecha adds none by itself, and has nothing to
 * watch of its own.
 *
 * The address says what is on screen, so Back, reload and a restored tab work: #/ is home,
 * #/search/…, #/catalog/…, #/title/{type}/{id}/{video}, #/play/… and #/addons.
 */
import './noPageMenu';
import { cmd, on } from './client';
import { incognito } from './incognito';
import { extraOf, homeRows, parseCatalogAnswer, parseMetaAnswer, parseStreamsAnswer, parseSubtitlesAnswer, searchRows, subtitleExtra, type Addon, type CatalogRow, type Details, type Preview, type Stream, type Video } from './lib/addonProtocol';
import { clock, fileType, unreadable } from './lib/playback';
import { shownSpaceColor } from './lib/spaceTint';
import { searchEngine } from './lib/url';
import { episodeCode, episodesOf, markOf, matchStream, nextVideo, recordPosition, resumeTime, sameTitle, seasonsOf, toContinue, type StreamMark, type Watching } from './lib/watching';
import { ICONS, type IconName } from './ui/icons';
import type { UiState } from '../shared/types';
import { addonsView } from './watchAddons';
import { addons, askAll, askCatalog, changeWatched, leaveCookiesOut, load, onChange, refreshManifests, watched } from './watchData';
import { h, icon, picture } from './watchDom';
import { closePlayer, openInPlayer, play, playing } from './watchPlayer';
import { askDialog, toast } from './settingsUi';

const view = document.getElementById('view')!;
const query = document.getElementById('query') as HTMLInputElement;

let state: UiState | undefined;
const locale = document.documentElement.lang || 'en';

const link = (...parts: string[]) => `#/${parts.map(encodeURIComponent).join('/')}`;
const titleLink = (title: { type: string; id: string }, videoId?: string) => link('title', title.type, title.id, ...(videoId && videoId !== title.id ? [videoId] : []));
/** Which add-on, in an address: not its own address, which can hold its settings. */
const keyOf = (addon: Addon) => `${addon.manifest.id}~${[...addon.url].reduce((n, c) => (n * 33 + c.charCodeAt(0)) >>> 0, 5381).toString(36)}`;

const TYPE_NAMES: Record<string, string> = { movie: 'Movies', series: 'Series', channel: 'Channels', tv: 'Live TV' };
const typeName = (type: string) => TYPE_NAMES[type] ?? type.charAt(0).toUpperCase() + type.slice(1);

/** A new tab in the window's Space, with that Space's logins. */
const openTab = (url: string) => cmd('newTab')(url);
const webLink = (url: string, props: Record<string, string>, ...children: Array<Node | string | undefined>) =>
  h('a', { href: url, rel: 'noreferrer', ...props, onClick: (e: MouseEvent) => (e.preventDefault(), openTab(url)) }, ...children);

/** Titles seen in a catalog: enough for their page to show something before their details arrive. */
const previews = new Map<string, Preview>();
const previewKey = (type: string, id: string) => `${type}/${id}`;

// ---- cards and rows ----------------------------------------------------------------

function card(title: Preview): HTMLElement {
  previews.set(previewKey(title.type, title.id), title);
  return h(
    'li',
    {},
    h('a', { class: title.shape === 'poster' ? 'card' : `card ${title.shape}`, href: titleLink(title), tabindex: -1 }, h('span', { class: 'poster' }, h('span', { class: 'unseen', 'aria-hidden': true }, title.name), picture(title.poster)), h('span', { class: 'name' }, title.name), h('span', { class: 'year' }, title.year ?? '')),
  );
}

const placeholders = (n: number) => Array.from({ length: n }, () => h('li', { 'aria-hidden': true }, h('span', { class: 'card waiting' }, h('span', { class: 'poster' }), h('span', { class: 'name' }), h('span', { class: 'year' }))));

/** One card of each list takes part in Tab; the arrow keys go on from it. */
function fill(list: HTMLElement, items: HTMLElement[]) {
  list.replaceChildren(...items);
  list.querySelector('a.card')?.setAttribute('tabindex', '0');
  fit(list);
}

/** The arrows of a row are there when it goes on past the window's edge. */
const fit = (list: HTMLElement) => list.parentElement?.classList.toggle('fits', list.scrollWidth <= list.clientWidth);
const widths = new ResizeObserver((entries) => entries.forEach((e) => fit(e.target as HTMLElement)));

function row(heading: Array<Node | string>, list: HTMLElement, more?: HTMLElement): HTMLElement {
  const scroll = (way: 1 | -1) => list.scrollBy({ left: way * list.clientWidth * 0.85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  const arrow = (name: IconName, label: string, way: 1 | -1) => h('button', { class: 'round', type: 'button', tabindex: -1, 'aria-label': label, onClick: () => scroll(way) }, icon(name));
  widths.observe(list);
  return h('section', { class: 'row' }, h('div', { class: 'row-head' }, h('h2', {}, ...heading), h('span', { class: 'spacer' }), more, h('span', { class: 'arrows' }, arrow('arrowLeft', 'Scroll back', -1), arrow('arrowRight', 'Scroll forward', 1))), list);
}

const cards = () => h('ul', { class: 'cards' });
const catalogHeading = ({ catalog, addon }: CatalogRow) => [catalog.name, h('small', {}, `${typeName(catalog.type)}, ${addon.manifest.name}`)];

/** Runs `fn` once when `el` is about to be seen. */
function whenNear(el: HTMLElement, fn: () => void, signal: AbortSignal) {
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      fn();
    },
    { rootMargin: '500px' },
  );
  observer.observe(el);
  signal.addEventListener('abort', () => observer.disconnect());
}

/** How many titles a row on the home page shows. */
const ROW = 40;

function catalogRow(from: CatalogRow, signal: AbortSignal): HTMLElement {
  const { addon, catalog, extra } = from;
  const list = cards();
  const all = h('a', { class: 'more', href: link('catalog', keyOf(addon), catalog.type, catalog.id) }, 'See All');
  // Only where there is more to see than the row.
  all.hidden = !extraOf(catalog, 'skip') && !extraOf(catalog, 'genre');
  const section = row(catalogHeading(from), list, all);
  const read = async () => {
    fill(list, placeholders(9));
    try {
      const titles = parseCatalogAnswer(await askCatalog(addon, catalog.type, catalog.id, extra), addon.url);
      if (titles.length > ROW) all.hidden = false;
      if (titles.length) fill(list, titles.slice(0, ROW).map(card));
      else section.remove();
    } catch {
      list.replaceChildren(h('li', { class: 'silent' }, `${addon.manifest.name} didn’t answer.`, h('button', { class: 'button', type: 'button', onClick: read }, 'Try Again')));
      fit(list);
    }
  };
  fill(list, placeholders(9));
  whenNear(section, () => void read(), signal);
  return section;
}

// ---- continue watching -----------------------------------------------------------------

const minutesLeft = (w: Watching) => Math.max(1, Math.round((w.duration - w.time) / 60));

function continueCard(w: Watching): HTMLElement {
  const left = !w.duration ? 'Next episode' : `${minutesLeft(w)} min left`;
  const detail = [episodeCode(w.episode), left].filter(Boolean).join(', ');
  const forget = h('button', { class: 'round forget', type: 'button', 'aria-label': `Remove ${w.name} from Continue Watching`, onClick: () => void changeWatched((list) => list.filter((x) => !sameTitle(x, w))) }, icon('close'));
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'card landscape', href: link('play', w.type, w.id, w.videoId), tabindex: -1 },
      h('span', { class: 'poster' }, h('span', { class: 'unseen', 'aria-hidden': true }, w.name), picture(w.background ?? w.poster), h('span', { class: 'go' }, icon('play')), w.duration > 0 && progress(w.time / w.duration)),
      h('span', { class: 'name' }, w.name),
      h('span', { class: 'year' }, detail),
    ),
    forget,
  );
}

function progress(part: number): HTMLElement {
  const bar = h('span', { class: 'progress' }, h('span'));
  (bar.firstChild as HTMLElement).style.width = `${Math.round(Math.min(1, part) * 100)}%`;
  return bar;
}

export async function clearWatched() {
  const answer = await askDialog({ message: 'Forget what was watched?', detail: 'Continue Watching empties, and films and episodes start from the beginning again.', buttons: ['Forget', 'Cancel'], defaultId: 0, cancelId: 1 });
  if (answer === 0) await changeWatched(() => []);
}

function continueRow(): HTMLElement | undefined {
  const list = toContinue(watched);
  if (!list.length) return undefined;
  const items = cards();
  fill(items, list.slice(0, 30).map(continueCard));
  const section = row(['Continue Watching'], items, h('button', { class: 'more', type: 'button', onClick: () => void clearWatched() }, 'Clear'));
  section.id = 'continue';
  return section;
}

// ---- the views -------------------------------------------------------------------------

type View = { title: string; nodes: Array<Node | undefined>; focus?: HTMLElement; ready?: () => void };

function home(signal: AbortSignal): View {
  if (!addons.some((a) => a.enabled)) return { title: 'Watch', ...addonsView(clearWatched, true) };
  const rows = homeRows(addons).map((r) => catalogRow(r, signal));
  const none = !rows.length && h('p', { class: 'empty' }, 'Your add-ons have no catalogs to browse. Search for a title instead.');
  return { title: 'Watch', nodes: [continueRow(), ...rows, ...(none ? [none] : [])] };
}

function search(text: string): View {
  const rows = searchRows(addons, text);
  const status = h('p', { class: 'status', role: 'status' }, 'Searching…');
  const results = h('div');
  const silent = new Set<string>();
  let [waiting, found] = [rows.length, 0];
  const tell = () => {
    const quiet = silent.size ? ` ${new Intl.ListFormat(locale).format([...silent])} didn’t answer.` : '';
    status.textContent = (waiting ? 'Searching…' : found ? '' : rows.length ? `Nothing found for “${text}”.` : 'None of your add-ons can search.') + quiet;
  };
  for (const from of rows) {
    const { addon, catalog, extra } = from;
    void askCatalog(addon, catalog.type, catalog.id, extra)
      .then((answer) => {
        const titles = parseCatalogAnswer(answer, addon.url);
        if (!titles.length) return;
        found += titles.length;
        const list = cards();
        fill(list, titles.slice(0, 60).map(card));
        // In the order they answer, so nothing moves under the pointer.
        results.append(row(catalogHeading(from), list));
      })
      .catch(() => silent.add(addon.manifest.name))
      .finally(() => (waiting--, tell()));
  }
  if (!rows.length) tell();
  return { title: `${text} · Watch`, nodes: [h('h1', {}, `Results for “${text}”`), status, results] };
}

function catalogView([key, type, id, chosen]: string[], signal: AbortSignal): View {
  const from = homeRows(addons).find((r) => keyOf(r.addon) === key && r.catalog.type === type && r.catalog.id === id);
  if (!from) return missing('This catalog isn’t there any more.');
  const { addon, catalog, extra } = from;
  const genre = extraOf(catalog, 'genre');
  const current = chosen || extra.genre || '';
  const grid = h('ul', { class: 'grid' });
  const end = h('p', { class: 'status', role: 'status' });
  const seen = new Set<string>();
  let skip = 0;
  const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && void read(), { rootMargin: '1200px' });
  signal.addEventListener('abort', () => observer.disconnect());

  async function read() {
    observer.disconnect();
    const waiting = placeholders(skip ? 12 : 24);
    grid.append(...waiting);
    try {
      const titles = parseCatalogAnswer(await askCatalog(addon, type, id, { ...extra, genre: current || undefined, skip: skip || undefined }), addon.url);
      const fresh = titles.filter((t) => !seen.has(t.id));
      for (const t of fresh) seen.add(t.id);
      skip += titles.length;
      for (const w of waiting) w.remove();
      const first = !grid.childElementCount;
      grid.append(...fresh.map(card));
      if (first) grid.querySelector('a.card')?.setAttribute('tabindex', '0');
      if (!seen.size) end.textContent = 'Nothing here.';
      // Until an answer brings nothing new, or the catalog has no pages.
      if (fresh.length && extraOf(catalog, 'skip')) observer.observe(end);
    } catch {
      for (const w of waiting) w.remove();
      end.replaceChildren(`${addon.manifest.name} didn’t answer. `, h('button', { class: 'button', type: 'button', onClick: () => (end.replaceChildren(), void read()) }, 'Try Again'));
    }
  }
  void read();

  const select =
    genre?.options.length &&
    h(
      'select',
      { 'aria-label': 'Genre', onChange: (e: Event) => location.replace(link('catalog', key, type, id, (e.target as HTMLSelectElement).value)) },
      !genre.required && h('option', { value: '' }, 'All genres'),
      ...genre.options.map((o) => h('option', { value: o, selected: o === current }, o)),
    );
  return { title: `${catalog.name} · Watch`, nodes: [h('div', { class: 'page-head' }, h('h1', {}, ...catalogHeading(from)), h('span', { class: 'spacer' }), select || undefined), grid, end] };
}

const missing = (text: string): View => ({ title: 'Watch', nodes: [h('p', { class: 'empty' }, text, ' ', h('a', { href: '#/' }, 'Back to Watch'))] });

// ---- a title ------------------------------------------------------------------------------

/** Its details, from whichever add-on answers first; what a catalog said of it when none does. */
async function detailsOf(type: string, id: string): Promise<Details | undefined> {
  const asked = askAll('meta', type, id).map(async ({ addon, answer }) => {
    const details = parseMetaAnswer(await answer, addon.url);
    if (!details) throw new Error('Unknown');
    // It goes by the id it was asked with.
    return { ...details, type, id };
  });
  const known = await Promise.any(asked).catch(() => undefined);
  if (known) return known;
  const before = watched.find((w) => sameTitle(w, { type, id }));
  const preview = previews.get(previewKey(type, id)) ?? (before && { type, id, name: before.name, poster: before.poster, shape: 'poster' as const });
  return preview && { ...preview, genres: [], directors: [], cast: [], videos: [], live: type === 'tv' };
}

const videoOf = (details: Details, videoId: string) => details.videos.find((v) => v.id === videoId);

/** The streams of a film or an episode, by add-on, each arriving on its own. */
function streamsOf(details: Details, video: Video | undefined): Array<{ addon?: Addon; streams: Promise<Stream[]> }> {
  // The title came with its streams: nobody else is asked.
  if (video?.streams) return [{ streams: Promise.resolve(video.streams) }];
  return askAll('stream', details.type, video?.id ?? details.id).map(({ addon, answer }) => ({ addon, streams: answer.then((a) => parseStreamsAnswer(a, addon.url)) }));
}

function start(details: Details, video: Video | undefined, addon: Addon | undefined, stream: Extract<Stream, { kind: 'url' }>, fromStart = false) {
  const videoId = video?.id ?? details.id;
  const mark = markOf(addon?.url ?? '', stream);
  const before = watched.find((w) => sameTitle(w, details));
  const next = video && nextVideo(details.videos, video.id, Date.now());
  const address = link('play', details.type, details.id, videoId);
  if (location.hash !== address) {
    // Its own entry, for Back to leave the player. The title's page stays underneath.
    history.pushState(null, '', address);
    shown = address;
    pushed = true;
  }
  const episode = [episodeCode(video), video?.title].filter(Boolean).join(' ');
  document.title = `${episode ? `${details.name}, ${episode}` : details.name} · Watch`;
  play({
    heading: details.name,
    detail: episode,
    url: stream.url,
    filename: stream.filename,
    start: fromStart ? 0 : resumeTime(before, videoId),
    live: details.live,
    subtitles: stream.subtitles,
    moreSubtitles: askAll('subtitles', details.type, videoId, subtitleExtra(stream)).map(({ addon: from, answer }) => answer.then((a) => parseSubtitlesAnswer(a, from.url))),
    next: next && {
      label: [episodeCode(next), next.title].filter(Boolean).join(' '),
      play: () => void startLike(details, next, mark, true),
    },
    close: () => leave(details, videoId),
    position: (time, duration) => void changeWatched((list) => recordPosition(list, { title: details, video, time, duration, stream: mark, now: Date.now() })),
  });
}

/** Plays a video with the stream chosen before for this title, or shows the ones there are. */
async function startLike(details: Details, video: Video | undefined, mark: StreamMark | undefined, fromStart = false) {
  const from = streamsOf(details, video).find(({ addon }) => (addon?.url ?? '') === mark?.addon);
  const here = shown;
  const stream = mark && from && (await from.streams.then((s) => matchStream(s, mark)).catch(() => undefined));
  // Gone elsewhere in the meantime.
  if (shown !== here) return;
  if (stream) {
    // The next episode takes the place of the one before: Back goes to the title.
    history.replaceState(null, '', link('play', details.type, details.id, video?.id ?? details.id));
    shown = location.hash;
    return start(details, video, from!.addon, stream, fromStart);
  }
  toast(video ? `Choose a stream for ${episodeCode(video) || video.title}` : 'That stream isn’t offered any more. Choose another.');
  leave(details, video?.id ?? details.id);
}

/** Whether the title's page is the entry before the player's in the tab's history. */
let pushed = false;
/** The page to land on when going back to it: the last episode played, not the first. */
let landing: string | undefined;

/** Out of the player, to the title's page. */
function leave(title: { type: string; id: string }, videoId: string) {
  closePlayer();
  if (!pushed) return location.replace(titleLink(title, videoId));
  landing = titleLink(title, videoId);
  history.back();
}

function streamRow(details: Details, video: Video | undefined, addon: Addon | undefined, stream: Stream): HTMLElement {
  const about = (kind: string, name: IconName) => [
    icon(name),
    h('span', { class: 'stream-text' }, h('strong', {}, stream.name || kind), stream.description && h('span', { class: 'stream-about' }, stream.description), stream.name && kind && h('span', { class: 'stream-kind' }, kind)),
  ];
  if (stream.kind === 'url') {
    const type = fileType(stream.url, stream.filename);
    const run = () => (unreadable(type) ? void openInPlayer(stream.url, type) : start(details, video, addon, stream));
    return h('button', { class: 'stream', type: 'button', onClick: run }, ...about(unreadable(type) ? `${type!.toUpperCase()} file, opens in your own player` : '', unreadable(type) ? 'external' : 'play'));
  }
  if (stream.kind === 'youtube') return webLink(stream.url, { class: 'stream' }, ...about('Opens YouTube', 'external'));
  if (stream.kind === 'external') return webLink(stream.url, { class: 'stream' }, ...about(`Opens ${new URL(stream.url).hostname}`, 'external'));
  if (stream.kind === 'title') return h('a', { class: 'stream', href: titleLink(stream, stream.videoId) }, ...about('Goes to its page', 'arrowRight'));
  // A plain link: whichever app takes magnet links gets it, once the person agrees.
  if (stream.kind === 'torrent') return h('a', { class: 'stream', href: stream.magnet }, ...about('Open in your torrent app', 'external'));
  return h('div', { class: 'stream off' }, ...about('Flecha can’t open this kind of stream', 'close'));
}

function whereToWatch(details: Preview): HTMLElement {
  const engine = searchEngine(state?.searchEngine);
  const words = `${details.name} ${details.year ?? ''} where to watch`.replace(/\s+/g, ' ');
  return webLink(engine.url.replace('%s', encodeURIComponent(words)), { class: 'button' }, icon('search'), 'Find Where to Watch It');
}

function titleView([type, id, asked]: string[], signal: AbortSignal): View {
  const preview = previews.get(previewKey(type, id));
  const page = h('article', { class: 'title' });
  const waiting = h('h1', {}, preview?.name ?? '');
  page.append(h('div', { class: 'title-info' }, waiting));
  void detailsOf(type, id).then((details) => {
    if (signal.aborted) return;
    if (!details) return page.replaceChildren(h('p', { class: 'empty' }, 'None of your add-ons knows this title.', ' ', h('a', { href: '#/' }, 'Back to Watch')));
    showTitle(page, details, asked, signal);
    document.title = `${details.name} · Watch`;
  });
  return { title: `${preview?.name ?? 'Title'} · Watch`, nodes: [page] };
}

function showTitle(page: HTMLElement, details: Details, asked: string | undefined, signal: AbortSignal) {
  const before = watched.find((w) => sameTitle(w, details));
  const { videos } = details;
  const seasons = seasonsOf(videos);
  let video = videos.length ? ((asked && videoOf(details, asked)) || (before && videoOf(details, before.videoId)) || (details.defaultVideoId && videoOf(details, details.defaultVideoId)) || episodesOf(videos, seasons[0])[0]) : undefined;
  let choosing: AbortController | undefined;

  const facts = [details.year, details.runtime, details.genres.join(', '), details.rating && `IMDb ${details.rating}`].filter((f): f is string => !!f);
  const people = (label: string, names: string[]) => !!names.length && h('p', { class: 'people' }, h('span', {}, label), ' ', names.join(', '));
  const action = h('div', { class: 'title-actions' });
  const streams = h('section', { class: 'streams', 'aria-label': 'Streams' });
  const episodes = h('section', { class: 'episodes' });

  const choose = (next: Video | undefined) => {
    choosing?.abort();
    choosing = new AbortController();
    video = next;
    showStreams(choosing.signal);
  };

  function showStreams(chosen: AbortSignal) {
    const now = watched.find((w) => sameTitle(w, details));
    const videoId = video?.id ?? details.id;
    const time = resumeTime(now, videoId);
    const heading = h('h2', {}, 'Streams', video && h('small', {}, [episodeCode(video), video.title].filter(Boolean).join(' ')));
    const groups = h('div', { class: 'groups' });
    const status = h('p', { class: 'status', role: 'status' });
    const search = h('div', { class: 'where', hidden: true }, h('p', {}, 'None of your add-ons has a stream for this title. A search shows the services that rent, sell or stream it.'), whereToWatch(details));
    action.replaceChildren();
    streams.replaceChildren(heading, groups, status, search);

    const from = streamsOf(details, video);
    let [waiting, found, best] = [from.length, 0, Infinity];
    const tell = () => {
      if (waiting) status.textContent = 'Asking your add-ons…';
      else if (video?.released && video.released > Date.now() && !found) status.textContent = `Out on ${new Date(video.released).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })}.`;
      else status.textContent = '';
      search.hidden = waiting > 0 || found > 0;
      action.hidden = !waiting && !action.childElementCount;
    };
    from.forEach(({ addon, streams: coming }, i) => {
      const group = h('div', { class: 'group' });
      // Where it belongs, in the add-ons' order, whoever answers first.
      groups.append(group);
      const name = h('h3', {}, addon?.manifest.name ?? 'With this title');
      coming
        .then((list) => {
          if (chosen.aborted || !list.length) return;
          found += list.length;
          group.append(name, ...list.map((s) => streamRow(details, video, addon, s)));
          const again = now?.stream && now.stream.addon === (addon?.url ?? '') ? matchStream(list, now.stream) : undefined;
          const first = again ?? list.find((s) => s.kind === 'url' && !unreadable(fileType(s.url, s.filename)));
          const rank = again ? -1 : i;
          if (first?.kind !== 'url' || rank >= best) return;
          best = rank;
          action.replaceChildren(
            h('button', { class: 'button primary play', type: 'button', onClick: () => start(details, video, addon, first) }, icon('play'), time ? `Resume at ${clock(time)}` : 'Play'),
            ...(time ? [h('button', { class: 'button', type: 'button', onClick: () => start(details, video, addon, first, true) }, 'From the Beginning')] : []),
          );
        })
        .catch(() => !chosen.aborted && group.append(name, h('p', { class: 'silent' }, 'Didn’t answer.')))
        .finally(() => (waiting--, chosen.aborted || tell()));
    });
    tell();
  }

  function showEpisodes(season: number | undefined) {
    const seen = watched.find((w) => sameTitle(w, details))?.seen ?? {};
    const select =
      seasons.length > 1 &&
      h('select', { 'aria-label': 'Season', onChange: (e: Event) => showEpisodes(Number((e.target as HTMLSelectElement).value)) }, ...seasons.map((s) => h('option', { value: s, selected: s === season }, s ? `Season ${s}` : 'Specials')));
    const list = h('ol', { class: 'episode-list' });
    for (const each of episodesOf(videos, season)) {
      const part = seen[each.id] ?? 0;
      const late = !!each.released && each.released > Date.now();
      const date = each.released && new Date(each.released).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
      const item = h(
        'button',
        { class: `episode${late ? ' late' : ''}`, type: 'button', 'aria-current': each === video && 'true' },
        h('span', { class: 'still' }, picture(each.thumbnail), part > 0 && progress(part)),
        h('span', { class: 'episode-text' }, h('strong', {}, `${each.episode ? `${each.episode}. ` : ''}${each.title || 'Episode'}`), h('span', { class: 'date' }, [date, part >= 1 && 'Watched'].filter(Boolean).join(', ')), each.overview && h('span', { class: 'overview' }, each.overview)),
      );
      item.onclick = () => {
        list.querySelector('[aria-current]')?.removeAttribute('aria-current');
        item.setAttribute('aria-current', 'true');
        history.replaceState(null, '', titleLink(details, each.id));
        shown = location.hash;
        choose(each);
      };
      list.append(h('li', {}, item));
    }
    episodes.replaceChildren(h('div', { class: 'row-head' }, h('h2', {}, seasons.length ? 'Episodes' : 'Videos'), h('span', { class: 'spacer' }), select || undefined), list);
  }

  const backdrop = details.background && h('div', { class: 'backdrop', 'aria-hidden': true }, picture(details.background, true));
  const info = h(
    'div',
    { class: 'title-info' },
    h('h1', {}, details.name),
    !!facts.length && h('p', { class: 'facts' }, ...facts.map((f) => h('span', {}, f))),
    action,
    details.description && h('p', { class: 'description' }, details.description),
    people('Directed by', details.directors),
    people('With', details.cast),
    details.trailer && webLink(details.trailer, { class: 'more' }, 'Trailer on YouTube'),
    episodes,
  );
  page.replaceChildren(...(backdrop ? [backdrop] : []), info, streams);
  if (videos.length) showEpisodes(video?.season);
  else episodes.remove();
  choose(video);
  signal.addEventListener('abort', () => choosing?.abort());
}

/** #/play/…: Continue watching, and a player that was on screen when the page was reloaded. */
function resume([type, id, videoId]: string[], signal: AbortSignal): View {
  void detailsOf(type, id).then((details) => {
    if (signal.aborted) return;
    if (!details) return location.replace(titleLink({ type, id }, videoId));
    return startLike(details, videoOf(details, videoId), watched.find((w) => sameTitle(w, { type, id }))?.stream);
  });
  return { title: 'Watch', nodes: [h('p', { class: 'empty', role: 'status' }, 'Finding your stream…')] };
}

// ---- getting around ---------------------------------------------------------------------

let shown = '';
let showing = new AbortController();
/** Views to come back to as they were, scrolled where they were. */
const kept = new Map<string, { nodes: Node[]; scroll: number; title: string; showing: AbortController }>();
let current: { hash: string; keep: boolean; title: string } | undefined;

function route() {
  if (landing && location.hash.startsWith('#/title/')) history.replaceState(null, '', landing);
  landing = undefined;
  const hash = location.hash || '#/';
  if (hash === shown) return;
  pushed = false;
  shown = hash;
  closePlayer();
  if (current?.keep) kept.set(current.hash, { nodes: [...view.childNodes], scroll: view.scrollTop, title: current.title, showing });
  else showing.abort();
  for (const old of [...kept.keys()].slice(0, -4)) forget(old);

  let parts: string[];
  try {
    parts = hash.slice(2).split('/').map(decodeURIComponent);
  } catch {
    parts = [''];
  }
  const [name, ...rest] = parts;
  const toAddons = document.getElementById('to-addons')!;
  if (name === 'addons') toAddons.setAttribute('aria-current', 'page');
  else toAddons.removeAttribute('aria-current');
  if (name !== 'search') query.value = '';
  else if (document.activeElement !== query) query.value = rest[0] ?? '';

  const before = kept.get(hash);
  if (before) {
    kept.delete(hash);
    showing = before.showing;
    view.replaceChildren(...before.nodes);
    view.scrollTop = before.scroll;
    document.title = before.title;
    current = { hash, keep: true, title: before.title };
    return;
  }
  showing = new AbortController();
  const { signal } = showing;
  const next =
    name === 'search' && rest[0]
      ? search(rest[0])
      : name === 'catalog' && rest.length >= 3
        ? catalogView(rest, signal)
        : name === 'title' && rest.length >= 2
          ? titleView(rest, signal)
          : name === 'play' && rest.length >= 3
            ? resume(rest, signal)
            : name === 'addons'
              ? { title: 'Add-ons · Watch', ...addonsView(clearWatched) }
              : home(signal);
  view.replaceChildren(...next.nodes.filter((n): n is Node => !!n));
  view.scrollTop = 0;
  document.title = next.title;
  current = { hash, keep: ['', 'search', 'catalog'].includes(name), title: next.title };
  // Whoever uses the keyboard goes on from the top of what is new, unless they are typing.
  if (document.activeElement === document.body) view.focus({ preventScroll: true });
}

function forget(hash: string) {
  kept.get(hash)?.showing.abort();
  kept.delete(hash);
}

/** Draws what is on screen again. */
function again() {
  for (const hash of [...kept.keys()]) forget(hash);
  if (current) current.keep = false;
  shown = '';
  route();
}

onChange((what) => {
  if (what === 'addons') {
    // A film goes on; the rest is drawn again.
    if (!playing()) return again();
    for (const hash of [...kept.keys()]) forget(hash);
    return;
  }
  // The row alone, whether home is on screen or kept for later.
  const nodes = [...view.childNodes, ...[...kept.values()].flatMap((k) => k.nodes)];
  const old = nodes.find((n): n is HTMLElement => n instanceof HTMLElement && n.id === 'continue');
  if (old) old.replaceChildren(...(continueRow()?.childNodes ?? []));
  else forget('#/');
});

// Typing searches after a pause; it takes one step back to leave the results.
let typing: ReturnType<typeof setTimeout> | undefined;
const searchNow = () => {
  clearTimeout(typing);
  const text = query.value.trim();
  const to = text ? link('search', text) : '#/';
  if (location.hash.startsWith('#/search/')) location.replace(to);
  else if (text) location.hash = to;
};
query.addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(searchNow, 400);
});
(document.getElementById('search') as HTMLFormElement).onsubmit = (e) => (e.preventDefault(), searchNow());

window.addEventListener('keydown', (e) => {
  if (e.key === '/' && !(e.target instanceof HTMLInputElement) && document.getElementById('player')!.hidden) {
    e.preventDefault();
    query.select();
  }
  if (!e.key.startsWith('Arrow') || e.metaKey || e.ctrlKey || e.altKey) return;
  const from = (e.target as Element).closest?.<HTMLElement>('.card');
  const to = from && neighbour(from, e.key);
  if (!to) return;
  e.preventDefault();
  to.focus({ preventScroll: true });
  to.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});
// Tab comes back to the card it left.
view.addEventListener('focusin', (e) => {
  const card = (e.target as Element).closest<HTMLElement>('.card');
  if (!card || card.tabIndex === 0) return;
  card.closest('ul')!.querySelector('.card[tabindex="0"]')?.setAttribute('tabindex', '-1');
  card.tabIndex = 0;
});

/** The card an arrow key goes to, by where they are on screen. */
function neighbour(card: HTMLElement, key: string): HTMLElement | undefined {
  const at = card.getBoundingClientRect();
  const middle = at.left + at.width / 2;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const item = card.closest('li')!;
    return (key === 'ArrowLeft' ? item.previousElementSibling : item.nextElementSibling)?.querySelector<HTMLElement>('a.card') ?? undefined;
  }
  let best: { card: HTMLElement; distance: number } | undefined;
  for (const other of view.querySelectorAll<HTMLElement>('a.card')) {
    const r = other.getBoundingClientRect();
    const down = key === 'ArrowDown' ? r.top - at.bottom : at.top - r.bottom;
    if (down < -4) continue;
    const distance = down * 10 + Math.abs(r.left + r.width / 2 - middle);
    if (!best || distance < best.distance) best = { card: other, distance };
  }
  return best?.card;
}

// ---- start ----------------------------------------------------------------------------------

for (const el of document.querySelectorAll<HTMLElement>('i[data-icon]')) if (el.dataset.icon! in ICONS) el.replaceWith(icon(el.dataset.icon as IconName));

const tint = () => state && document.documentElement.style.setProperty('--tint', shownSpaceColor(state.tint));
on('state', (next: UiState) => {
  state = next;
  tint();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', tint);
if (incognito) document.documentElement.dataset.incognito = '';

void (async () => {
  await Promise.all([leaveCookiesOut(), load()]);
  window.addEventListener('hashchange', route);
  route();
  void refreshManifests();
})().catch((err) => {
  console.error('Flecha Watch', err);
  view.replaceChildren(h('p', { class: 'empty' }, 'Watch couldn’t start. Close this tab and open it again.'));
});
