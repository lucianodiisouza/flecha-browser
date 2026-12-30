/**
 * What the Watch page reads and keeps: the add-ons somebody added, their answers, and what was
 * watched. All of it lives in this profile (chrome.storage.local).
 *
 * Add-ons are asked without cookies or a referrer, their answers are cut off when too long or
 * too slow, and each one is on its own: one that fails doesn't hold the others up.
 */
import { addonsFor, allowedAddonUrl, parseManifest, readBounded, resourceUrl, type Addon, type Manifest } from './lib/addonProtocol';
import { parseWatched, type Watching } from './lib/watching';
import { incognito } from './incognito';

const ADDONS = 'watch:addons';
const WATCHED = 'watch:watched';

const MB = 1024 * 1024;
const ANSWER = { limit: 8 * MB, ms: 15_000 };
const MANIFEST = { limit: 1 * MB, ms: 10_000 };
const SUBTITLES = { limit: 5 * MB, ms: 20_000 };
/** How long an answer is good for while the page is open. */
const KEEP_MS = 10 * 60_000;
const REFRESH_MS = 24 * 3_600_000;

export let addons: Addon[] = [];
/** The last one watched first. Empty in incognito, where nothing is kept. */
export let watched: Watching[] = [];

const listeners: Array<(what: 'addons' | 'watched') => void> = [];
export const onChange = (fn: (what: 'addons' | 'watched') => void) => void listeners.push(fn);

const parseAddons = (value: unknown): Addon[] => (Array.isArray(value) ? value.filter((a): a is Addon => typeof a?.url === 'string' && allowedAddonUrl(a.url) && !!a.manifest) : []);

export async function load() {
  const saved = await chrome.storage.local.get([ADDONS, WATCHED]);
  addons = parseAddons(saved[ADDONS]);
  watched = incognito ? [] : parseWatched(saved[WATCHED]);
  // Another Watch page changed something, or this one did.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[ADDONS]) {
      addons = parseAddons(changes[ADDONS].newValue);
      for (const fn of listeners) fn('addons');
    }
    if (changes[WATCHED] && !incognito) {
      watched = parseWatched(changes[WATCHED].newValue);
      for (const fn of listeners) fn('watched');
    }
  });
}

/** One change at a time, on what is saved now: two Watch pages can be open. */
const change = (key: string, fn: (value: unknown) => unknown) =>
  navigator.locks.request(key, async () => {
    if (incognito) return;
    const before = (await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({ [key]: fn(before) });
  });

export const changeAddons = (fn: (addons: Addon[]) => Addon[]) => change(ADDONS, (value) => fn(parseAddons(value)));
/** On screen at once: a title's page is drawn right after its player closes. */
export function changeWatched(fn: (watched: Watching[]) => Watching[]) {
  if (!incognito) watched = fn(watched);
  return change(WATCHED, (value) => fn(parseWatched(value)));
}

// ---- requests ------------------------------------------------------------------

const RULE = 47_001;

/**
 * Posters and films are loaded by the page's own elements, which would send this profile's
 * cookies along (an extension's page counts as the site itself) and take new ones. A network rule
 * for this tab leaves them out. Awaited before anything is shown.
 */
export async function leaveCookiesOut() {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id === undefined) return;
  await navigator.locks.request('watch:rule', async () => {
    const rule = (await chrome.declarativeNetRequest.getSessionRules()).find((r) => r.id === RULE);
    const tabIds = [...new Set([...(rule?.condition.tabIds ?? []), tab.id!])];
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [RULE],
      addRules: [
        {
          id: RULE,
          condition: { tabIds, initiatorDomains: [chrome.runtime.id], resourceTypes: ['image', 'media'] },
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'cookie', operation: 'remove' }], responseHeaders: [{ header: 'set-cookie', operation: 'remove' }] },
        },
      ],
    } as chrome.declarativeNetRequest.UpdateRuleOptions);
  });
}

async function fetchBytes(url: string, { limit, ms }: { limit: number; ms: number }) {
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(ms) });
  if (!response.ok) throw new Error(`It answered ${response.status}`);
  return { address: response.url, bytes: await readBounded(response, limit) };
}

async function fetchJson(url: string, bounds: { limit: number; ms: number }): Promise<unknown> {
  const { address, bytes } = await fetchBytes(url, bounds);
  // Sent on to somewhere an add-on may not be.
  if (!allowedAddonUrl(address)) throw new Error('It sent Flecha to an address that isn’t https');
  return JSON.parse(new TextDecoder().decode(bytes));
}

export const fetchSubtitles = async (url: string) => (await fetchBytes(url, SUBTITLES)).bytes;

export async function fetchManifest(address: string): Promise<Manifest> {
  const manifest = parseManifest(await fetchJson(address, MANIFEST), address);
  if (!manifest) throw new Error('Not an add-on');
  return manifest;
}

const answers = new Map<string, { at: number; answer: Promise<unknown> }>();

/** An add-on's answer, asked once for a while. */
function ask(addon: Addon, resource: string, path: string[], extra?: Record<string, string | number | undefined>): Promise<unknown> {
  const url = resourceUrl(addon.url, resource, path, extra);
  const known = answers.get(url);
  if (known && Date.now() - known.at < KEEP_MS) return known.answer;
  const answer = fetchJson(url, ANSWER);
  answers.set(url, { at: Date.now(), answer });
  // A failure is worth another try.
  answer.catch(() => answers.delete(url));
  if (answers.size > 200) answers.delete(answers.keys().next().value!);
  return answer;
}

export const askCatalog = (addon: Addon, type: string, id: string, extra: Record<string, string | number | undefined>) => ask(addon, 'catalog', [type, id], extra);

/** The add-ons that answer a resource for a title, each with its answer on the way. */
export const askAll = (resource: 'meta' | 'stream' | 'subtitles', type: string, id: string, extra?: Record<string, string | number | undefined>) =>
  addonsFor(addons, resource, type, id).map((addon) => ({ addon, answer: ask(addon, resource, [type, id], extra) }));

/** Reads the manifests again once a day: catalogs come and go. An add-on that doesn't answer stays as it was. */
export async function refreshManifests() {
  if (incognito) return;
  const old = addons.filter((a) => a.enabled && Date.now() - a.checked > REFRESH_MS);
  const fresh = new Map<string, Manifest>();
  await Promise.allSettled(old.map(async (a) => fresh.set(a.url, await fetchManifest(a.url))));
  if (!fresh.size) return;
  await changeAddons((list) => list.map((a) => (fresh.get(a.url)?.id === a.manifest.id ? { ...a, manifest: fresh.get(a.url)!, checked: Date.now() } : a)));
}
