/**
 * Finds a page you have seen by its meaning (Settings › Privacy, off by default). While it's on, a
 * page that stays in front for a few seconds is kept: title, address, first lines, and its meaning
 * as numbers, made by a model on this computer through Ollama. The command bar asks here for the
 * pages nearest to what's typed. lib/pageSearch.ts has the rules, pageStore.ts the storage.
 *
 * A page seen in a Space with separate logins shows in that Space only, and goes with it. Never
 * kept: anything incognito, pages with a password or card field, and the addresses mayKeep() turns
 * down. A page that leaves the history leaves here too.
 */
import type { HistoryEntry, PageSearchStatus, Space, WindowView } from '../../shared/types';
import type { Store } from '../../shared/store';
import { OLLAMA, isCloud, trimText, type AiModel } from '../lib/localAi';
import { MAX_EXTRACT, MAX_READ, MIN_QUERY, idOf, keptTitle, mayKeep, pack, pageKey, pageText, pickEmbedder, rank, unread, type KeptPage } from '../lib/pageSearch';
import { handle } from '../hub';
import { incognito } from '../incognito';
import { allowOllama } from '../models';
import { forget, forgetAll, keep, pages } from './pageStore';

/** How long a page stays in front before it counts as seen. */
const SEEN_MS = 8000;
/** Titles taken from the history when this is turned on. */
const FROM_HISTORY = 2000;
const BATCH = 8;

let store: Store | undefined;
const on = () => !incognito && !!store?.state.pageSearch;

/** A Space's separate cookies and logins are a partition named after it; the others share the profile's, ''. */
const partitionOf = (space: Space) => (space.isolated && typeof chrome.flechaPrivate?.createTab === 'function' ? space.id : '');

// ---- the model ----------------------------------------------------------------------------

/** Throws while Ollama isn't running. */
async function embedder() {
  await allowOllama();
  const res = await fetch(`${OLLAMA}/api/tags`);
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  return pickEmbedder((((await res.json()) as { models?: AiModel[] }).models ?? []).filter((model) => !isCloud(model)));
}

/** `stay` is how long Ollama holds the model in memory afterwards. */
async function embed(model: string, input: string[], stay: string, signal?: AbortSignal): Promise<Int8Array[]> {
  const res = await fetch(`${OLLAMA}/api/embed`, { method: 'POST', body: JSON.stringify({ model, input, truncate: true, keep_alive: stay }), signal });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  return ((await res.json()) as { embeddings: number[][] }).embeddings.map(pack);
}

// ---- keeping pages ------------------------------------------------------------------------

/** Runs in the page: its first lines, unless it asks for a password or a card. */
function readPage(max: number) {
  if (document.querySelector('input[type="password"], input[autocomplete^="cc-"]')) return undefined;
  const longest = [...document.querySelectorAll<HTMLElement>('article, main, [role="main"]')].map((el) => el.innerText).sort((a, b) => b.length - a.length)[0] ?? '';
  const text = longest.length > 500 ? longest : (document.body?.innerText ?? '');
  // Twice what's kept: the blank space in it goes later.
  return { url: location.href, title: document.title, text: text.slice(0, max * 2) };
}

/** What was read of the pages waiting for the model. In memory only: later, their first lines do. */
const texts = new Map<string, string>();

async function seen(tabId: number) {
  if (!on()) return;
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || tab.incognito || tab.status !== 'complete' || !mayKeep(tab.url ?? '')) return;
  // Where the tab really is; if that can't be told, this throws and the page is left out.
  const space = (await chrome.flechaPrivate?.getTabPartition?.(tabId)) ?? '';
  const stillThere = () => !space || store!.state.spaces.some((s) => partitionOf(s) === space);
  const read = (await chrome.scripting.executeScript({ target: { tabId }, func: readPage, args: [MAX_READ] }))[0]?.result;
  // It may be known from the history, by a title from before this field was there.
  if (!read) return forget((page) => page.url === pageKey(tab.url!));
  const title = keptTitle(read.title);
  if (!title || !mayKeep(read.url) || !on() || !stillThere()) return;
  const url = pageKey(read.url);
  const id = idOf({ space, url });
  const { text } = trimText(read.text, MAX_READ);
  const extract = trimText(text, MAX_EXTRACT).text;
  const before = (await pages()).get(id);
  if (before?.vector && before.title === title && before.extract === extract) return keep([{ ...before, at: Date.now() }]);
  if (texts.size > 50) texts.clear();
  texts.set(id, text);
  await keep([{ space, url, title, extract, at: Date.now() }]);
  void readWaiting();
}

const timers = new Map<number, ReturnType<typeof setTimeout>>();
/** A tab came to the front, or its page changed there: count its seconds from now. */
function watch(tabId: number) {
  if (!on()) return;
  clearTimeout(timers.get(tabId));
  timers.set(
    tabId,
    setTimeout(() => {
      timers.delete(tabId);
      // Closed meanwhile, or a page no extension may read.
      void seen(tabId).catch(() => undefined);
    }, SEEN_MS),
  );
}

/** The last titles of the history, to have something to find from the first day. */
async function startFromHistory() {
  // The history doesn't say which Space a page was in, so its titles go to those that share their
  // logins, without the pages known to belong to another: kept from there before, or open there.
  const { spaces, tabs } = store!.state;
  if (!spaces.some((space) => !partitionOf(space))) return;
  const known = new Set([...(await pages()).values()].map((page) => page.url));
  for (const space of spaces) if (partitionOf(space)) for (const id of store!.allTabIds(space)) if (tabs[id]) known.add(pageKey(tabs[id].url));
  const found = new Map<string, KeptPage>();
  for (const { url = '', title = '', lastVisitTime } of await chrome.history.search({ text: '', startTime: 0, maxResults: FROM_HISTORY })) {
    const key = pageKey(url);
    if (title && title !== url && mayKeep(url) && !known.has(key) && !found.has(key)) found.set(key, { space: '', url: key, title: keptTitle(title), extract: '', at: lastVisitTime ?? 0 });
  }
  if (on()) await keep([...found.values()]);
}

let reading = false;
/**
 * Has the model read the pages it hasn't yet, a few at a time and at most a fifth of the time, so
 * a slow or busy Mac gets longer rests. Not on battery. If Ollama isn't running, the next page
 * seen tries again.
 */
async function readWaiting() {
  if (reading) return;
  reading = true;
  try {
    let model: Awaited<ReturnType<typeof embedder>>;
    while (on() && !(await chrome.storage.session.get('onBattery')).onBattery) {
      const all = await pages();
      model ??= await embedder();
      const batch = model ? unread([...all.values()], model.name).slice(0, BATCH) : [];
      if (!model || !batch.length) return;
      const started = Date.now();
      const vectors = await embed(model.name, batch.map((page) => pageText(model!, page, texts.get(idOf(page)))), '30s');
      // Left the history, or was read again, while the model worked.
      const still = batch.map((page, i) => ({ ...page, vector: vectors[i], model: model!.name })).filter((page, i) => all.get(idOf(page)) === batch[i]);
      if (!on()) return;
      await keep(still);
      for (const page of still) texts.delete(idOf(page));
      await new Promise((resolve) => setTimeout(resolve, Math.max(1000, 4 * (Date.now() - started))));
    }
  } catch (err) {
    console.info('Flecha: pages wait for Ollama', err);
  } finally {
    reading = false;
  }
}

// ---- finding them -------------------------------------------------------------------------

let asking: AbortController | undefined;
async function search(query: string, space: string): Promise<HistoryEntry[]> {
  asking?.abort();
  const text = query.trim();
  if (!on() || text.length < MIN_QUERY) return [];
  const mine = (asking = new AbortController());
  try {
    const here = [...(await pages()).values()].filter((page) => page.space === space);
    const model = here.length ? await embedder() : undefined;
    if (!model || mine.signal.aborted) return [];
    // Held a little longer than for reading: people try other words.
    const [question] = await embed(model.name, [model.query(text)], '2m', mine.signal);
    return rank(question, here.filter((page) => page.model === model.name)).map((page) => ({ url: page.url, title: page.title, visits: 0, lastVisit: page.at }));
  } catch {
    // Typed on, or Ollama isn't running: the bar shows its other results.
    return [];
  }
}

async function status(): Promise<PageSearchStatus> {
  const all = [...(await pages()).values()];
  const model = await embedder().catch(() => null);
  return {
    pages: all.length,
    waiting: model ? unread(all, model.name).length : all.filter((page) => !page.vector).length,
    ollama: model !== null,
    model: model?.name,
    multilingual: model?.multilingual,
  };
}

/** Clear Browsing Data with a time range: the history keeps a page that was also visited before it, this doesn't. */
export async function forgetPagesSince(since: number) {
  if (incognito) return;
  texts.clear();
  await forget((page) => page.at >= since);
}

/** These addresses left the history, or all did. */
function gone(urls: string[] | undefined) {
  texts.clear();
  const keys = new Set(urls?.map(pageKey));
  return urls ? forget((page) => keys.has(page.url)) : forgetAll();
}

let partitions: Set<string> | undefined;
/** Pages go with their Space: when it's deleted, or shares its logins from now on. */
function followSpaces() {
  const before = partitions;
  const there = (partitions = new Set(store!.state.spaces.map(partitionOf).concat('')));
  // It reads every page, so only once one left; and as the background starts, in case it stopped before this was done.
  const left = before ? [...before].some((partition) => !there.has(partition)) : on();
  if (incognito || !left) return;
  void forget((page) => !there.has(page.space)).catch((err) => console.error('Flecha: the pages of a Space that is gone are still kept', err));
}

// Listeners go on as the background starts, so the event that woke it isn't lost. What leaves the
// history leaves here even while this is off: turning it off can keep the pages.
if (!incognito) {
  chrome.history.onVisitRemoved.addListener(({ allHistory, urls }) => void gone(allHistory ? undefined : (urls ?? [])));
  chrome.tabs.onActivated.addListener(({ tabId }) => watch(tabId));
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => void (tab.active && (info.status === 'complete' || info.url) && watch(tabId)));
}

export function registerPageSearch(from: Store, view: () => WindowView) {
  store = from;
  followSpaces();
  let was = on();
  store.onChange(() => {
    followSpaces();
    if (on() === was) return;
    was = on();
    if (was) void startFromHistory().then(readWaiting);
  });
  handle({
    searchPages: (query: string) => search(String(query), partitionOf(from.activeSpaceOf(view()))),
    'settings:page-search': status,
    'settings:erase-page-search': async () => {
      await gone(undefined);
      return status();
    },
  });
}
