/**
 * The warning before a dangerous site, which Chromium leaves to a Google service that only
 * browsers with Google's own keys can ask. The lists (lib/unsafeSites.ts) are downloaded twice a
 * day and looked up here, so nobody learns what you open.
 *
 * Whole hosts are blocked by rules, before anything is asked of them; the tab then gets the
 * warning (unsafe.html). Single pages of shared hosts are looked up as the tab goes to them.
 */
import type { Store } from '../../shared/store';
import type { UnsafeSitesView } from '../../shared/types';
import { addressFor } from '../connection';
import { broadcast, handle } from '../hub';
import { incognito } from '../incognito';
import { allowRule, dangerOf, parseUnsafeList, plausible, textUpTo, unsafeRules, UNSAFE_RULES, type Danger, type UnsafeLists } from '../lib/unsafeSites';

const LISTS: Record<Danger, string> = { phishing: 'phishing-filter.txt', malware: 'urlhaus-filter-domains.txt' };
/** The project's own site, then its mirrors. */
const MIRRORS = ['https://malware-filter.gitlab.io/malware-filter/', 'https://curbengh.github.io/malware-filter/', 'https://malware-filter.pages.dev/'];
const KEY = 'unsafeSites';
/** Which lists the rules were made from: by their time, 0 for none. */
const RULES_KEY = 'unsafeRulesOf';
const ALLOWED_KEY = incognito ? 'incognito:unsafeAllowed' : 'unsafeAllowed';
const ALLOW_RULE = incognito ? UNSAFE_RULES.allowIncognito : UNSAFE_RULES.allow;
const ALARM = 'flecha-unsafe-sites';
const SOON = 'flecha-unsafe-sites-soon';
const FRESH_FOR = 12 * 60 * 60_000;
const MAX_SIZE = 20_000_000;
const PAGE = 'unsafe.html';

interface Saved {
  at: number;
  /** Each list as it came, and what its server calls this version. */
  lists: Partial<Record<Danger, { text: string; etag?: string }>>;
}

let on = false;
let saved: Saved | undefined;
let lists: UnsafeLists = {};
let allowed = new Set<string>();
let problem = false;

/** The lists are read once, when the first page needs them. */
const read = (async () => {
  const [local, session] = await Promise.all([chrome.storage.local.get(KEY), chrome.storage.session.get(ALLOWED_KEY)]);
  allowed = new Set((session[ALLOWED_KEY] as string[] | undefined) ?? []);
  saved = local[KEY] as Saved | undefined;
  for (const [danger, list] of Object.entries(saved?.lists ?? {})) lists[danger as Danger] = parseUnsafeList(list.text);
})().catch((err) => console.error('Flecha: the lists of dangerous sites couldn’t be read', err));

async function setRules() {
  // Both copies of the shell share the rules; the regular one sets them.
  if (incognito) return;
  const wanted = on ? unsafeRules(lists) : [];
  const have = (await chrome.declarativeNetRequest.getDynamicRules()).filter(({ id }) => id >= UNSAFE_RULES.first && id < UNSAFE_RULES.allow);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: have.map(({ id }) => id), addRules: wanted });
  await chrome.storage.local.set({ [RULES_KEY]: rulesOf() });
}

const rulesOf = () => (on ? (saved?.at ?? 0) : 0);

async function download(name: string, etag?: string): Promise<{ text: string; etag?: string } | 'same'> {
  let last: unknown;
  for (const mirror of MIRRORS) {
    try {
      const answer = await fetch(mirror + name, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', headers: etag ? { 'if-none-match': etag } : {}, signal: AbortSignal.timeout(60_000) });
      if (answer.status === 304) return 'same';
      if (!answer.ok) throw new Error(`${mirror} answered ${answer.status}`);
      return { text: await textUpTo(answer, MAX_SIZE), etag: answer.headers.get('etag') ?? undefined };
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

let updating: Promise<void> | undefined;
/** Downloads the lists if they are due. One at a time. */
function update(force = false): Promise<void> {
  return (updating ??= (async () => {
    await read;
    if (incognito || !on || (!force && saved && Date.now() - saved.at < FRESH_FOR)) return;
    // Through Tor or a proxy, as pages go: until that is there, nothing leaves.
    if (addressFor(MIRRORS[0]) !== MIRRORS[0]) return void (await chrome.alarms.create(SOON, { delayInMinutes: 1 }));
    const next: Saved = { at: Date.now(), lists: { ...saved?.lists } };
    let changed = false;
    problem = false;
    for (const danger of Object.keys(LISTS) as Danger[]) {
      try {
        const got = await download(LISTS[danger], saved?.lists[danger]?.etag);
        if (got === 'same') continue;
        const list = parseUnsafeList(got.text);
        if (!plausible(list, lists[danger])) throw new Error('the list is too short to be true');
        lists[danger] = list;
        next.lists[danger] = got;
        changed = true;
      } catch (err) {
        // The last one goes on serving, and the next hour tries again.
        problem = true;
        console.warn(`Flecha: the ${danger} list couldn’t be updated`, err);
      }
    }
    if (problem) next.at = saved?.at ?? 0;
    saved = next;
    await chrome.storage.local.set({ [KEY]: next });
    if (changed) await setRules();
    else await chrome.storage.local.set({ [RULES_KEY]: rulesOf() });
    broadcast('settings:changed');
  })()
    .catch((err) => console.error('Flecha: the lists of dangerous sites', err))
    .finally(() => (updating = undefined)));
}

let applied: boolean | undefined;
/** Follows Settings' "Warn before dangerous sites", on unless turned off. */
export function setUnsafeSites(enabled: boolean) {
  if (applied === enabled) return;
  applied = on = enabled;
  void read
    .then(async () => {
      // As Flecha starts, the rules are there from the last time, unless it was closed before they were made.
      if ((await chrome.storage.local.get(RULES_KEY))[RULES_KEY] !== rulesOf()) await setRules();
      if (enabled) await update();
    })
    .catch((err) => console.error('Flecha: the rules for dangerous sites', err));
}

if (!incognito) {
  void chrome.alarms.get(ALARM).then((alarm) => void (alarm ?? chrome.alarms.create(ALARM, { periodInMinutes: 60 })));
  chrome.alarms.onAlarm.addListener((alarm) => (alarm.name === ALARM || alarm.name === SOON) && void update());
}

// ---- the warning ------------------------------------------------------------------------

async function warn(tabId: number, url: string) {
  await read;
  const danger = on && dangerOf(url, lists, allowed);
  if (!danger) return;
  await chrome.tabs.update(tabId, { url: `${chrome.runtime.getURL(PAGE)}?${new URLSearchParams({ url, danger })}` }).catch(() => undefined);
}

chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId, url }) => void (frameId === 0 && warn(tabId, url)));
// Where a page sends you on to: the rules stop a host, and this looks up a page once it is there.
chrome.webNavigation.onErrorOccurred.addListener(({ tabId, frameId, url, error }) => void (frameId === 0 && error === 'net::ERR_BLOCKED_BY_CLIENT' && warn(tabId, url)));
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url, transitionQualifiers }) => {
  if (frameId === 0 && transitionQualifiers.some((q) => q === 'server_redirect' || q === 'client_redirect')) void warn(tabId, url);
});

/** How Settings shows it. */
export function unsafeSitesView(store: Store): UnsafeSitesView {
  const count = Object.values(lists).reduce((n, list) => n + list.hosts.size + [...list.pages.values()].reduce((m, pages) => m + pages.length, 0), 0);
  return { on: store.state.warnUnsafeSites !== false, updated: saved?.at || undefined, count, problem };
}

handle({
  /** "Open Anyway", for this host until Flecha is closed. */
  'unsafe:open': async (address: string, tabId?: number) => {
    await read;
    const url = String(address);
    if (!dangerOf(url, lists) || typeof tabId !== 'number') return;
    allowed.add(new URL(url).hostname);
    await chrome.storage.session.set({ [ALLOWED_KEY]: [...allowed] });
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ALLOW_RULE], addRules: allowRule(allowed, ALLOW_RULE) });
    await chrome.tabs.update(tabId, { url: addressFor(url, tabId) });
  },
});
