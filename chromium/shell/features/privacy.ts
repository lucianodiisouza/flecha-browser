/**
 * Privacy for every day (Settings › Privacy): puts lib/privacyRules.ts in place as session
 * rules, tells pages' scripts the same, takes trackers out of the addresses pages open at, and
 * clears what was asked to go with the last session.
 *
 * Not here, on purpose: made-up answers to canvas, fonts or screen size. A script finds out
 * that an extension changed them, and that alone picks this browser out of the crowd.
 */
import type { BrowserState, PrivacySettings } from '../../shared/types';
import { incognito } from '../incognito';
import { cleanLink } from '../lib/cleanLink';
import { needsHttps, PRIVACY_RULES, privacyRules, type RuleSettings } from '../lib/privacyRules';

/** Sites you chose to open without https in this Tor window. */
const PLAIN_KEY = 'plainHttpHosts';
const CLEARED_KEY = 'clearedLastSession';
const SCRIPTS: Array<[keyof PrivacySettings, string]> = [
  ['gpc', 'gpcPage'],
  ['trimReferrer', 'referrerPage'],
];

let settings: RuleSettings | undefined;
let plainHosts: string[] = [];
let applied = '';

/** Page loads that were cleaned: a site that sends them on to an address with trackers would do it again and again. */
const cleaned = new Set<string>();
/** Pages open at their address without its trackers, by the rules copied links are cleaned with. */
export function cleanPage({ url, method, requestId }: Pick<chrome.webRequest.OnBeforeRequestDetails, 'url' | 'method' | 'requestId'>): chrome.webRequest.BlockingResponse | undefined {
  const clean = method === 'GET' && !cleaned.has(requestId) ? cleanLink(url) : url;
  if (clean === url) return undefined;
  cleaned.add(requestId);
  if (cleaned.size > 100) cleaned.delete(cleaned.values().next().value!);
  return { redirectUrl: clean };
}
let applying = Promise.resolve();

/** Follows state.privacy, whoever changes it. `torWindow`: this is a Tor window's own Flecha. */
export function followPrivacy(next: PrivacySettings | undefined, torWindow: () => boolean) {
  // The last relay on the way can read and change what isn't encrypted.
  settings = torWindow() ? { ...next, httpsOnly: true } : next;
  // Each copy of the shell for its own windows. Only while it's on: every page would wait for the answer.
  const { onBeforeRequest } = chrome.webRequest;
  if (!settings?.cleanUrls) onBeforeRequest.removeListener(cleanPage);
  else if (!onBeforeRequest.hasListener(cleanPage)) onBeforeRequest.addListener(cleanPage, { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] }, ['blocking']);
  applying = applying.then(async () => {
    const wanted = JSON.stringify([settings, plainHosts, torWindow()]);
    if (wanted === applied) return;
    try {
      // Rules, scripts and the ping setting are one for every window: the regular copy sets them,
      // and in a Tor window's own Flecha, where that one has nothing to go by, the other.
      if (torWindow() === incognito) await applyEverywhere();
      // For its normal windows as well (⌘N opens one), whose settings go with its folder.
      if (torWindow()) await applyScripts(!settings?.torNoScripts);
      applied = wanted;
    } catch (err) {
      console.error('Flecha shell: a privacy setting couldn’t be applied', err);
    }
  });
  return applying;
}

async function applyEverywhere() {
  ({ [PLAIN_KEY]: plainHosts = [] } = (await chrome.storage.session.get(PLAIN_KEY)) as { [PLAIN_KEY]?: string[] });
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: PRIVACY_RULES, addRules: privacyRules(settings, plainHosts) });
  const have = new Set((await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPTS.map(([, id]) => id) })).map((script) => script.id));
  for (const [key, id] of SCRIPTS) {
    if (settings?.[key] && !have.has(id)) {
      await chrome.scripting.registerContentScripts([{ id, matches: ['http://*/*', 'https://*/*'], js: [`${id}.js`], world: 'MAIN', runAt: 'document_start', allFrames: true, matchOriginAsFallback: true, persistAcrossSessions: false }]);
    } else if (!settings?.[key] && have.has(id)) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  }
  // A private window's Flecha has them off from the start.
  if (incognito) return;
  const pings = chrome.privacy.websites.hyperlinkAuditingEnabled;
  if (settings?.noPings !== false) await pings.set({ value: false });
  else await pings.clear({});
}

/** Scripts in this Tor window's pages. */
async function applyScripts(allowed: boolean) {
  for (const primaryPattern of ['http://*/*', 'https://*/*']) {
    await chrome.contentSettings.javascript.set({ primaryPattern, setting: allowed ? 'allow' : 'block', scope: incognito ? 'incognito_session_only' : 'regular' });
  }
}

/** Whether HTTPS Only is what keeps this address from opening. */
export const heldForHttps = (address: string) => needsHttps(address, settings, plainHosts);

/** Lets a site open without https in this Tor window. */
export async function allowPlainHttp(address: string) {
  const { hostname } = new URL(address);
  plainHosts = [...new Set([...plainHosts, hostname])];
  await chrome.storage.session.set({ [PLAIN_KEY]: plainHosts });
  await applyEverywhere();
}

/**
 * Clears what was to go when Flecha quit. An extension isn't told of quitting in time, so it is
 * done as Flecha starts again, before it opens a page.
 */
export async function clearLastSession(state: BrowserState | undefined) {
  if (incognito || (await chrome.storage.session.get(CLEARED_KEY))[CLEARED_KEY]) return;
  await chrome.storage.session.set({ [CLEARED_KEY]: true });
  const { clearHistory, clearCookies, clearCache } = state?.privacy ?? {};
  if (!clearHistory && !clearCookies && !clearCache) return;
  await chrome.browsingData.remove(
    { since: 0 },
    {
      ...(clearHistory ? { history: true, downloads: true, formData: true } : {}),
      ...(clearCookies ? { cookies: true, localStorage: true, indexedDB: true, cacheStorage: true, serviceWorkers: true, fileSystems: true } : {}),
      ...(clearCache ? { cache: true } : {}),
    },
  );
  if (!clearCookies || typeof chrome.flechaPrivate?.clearPartition !== 'function') return;
  for (const space of state?.spaces ?? []) if (space.isolated) await chrome.flechaPrivate.clearPartition(space.id).catch(() => undefined);
}
