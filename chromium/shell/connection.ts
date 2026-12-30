/**
 * Settings › Connection in the background: tells Chromium where to send pages, starts the
 * native host's relay (native-host/connection.ts) to match, and holds the pages back whenever
 * a piece is missing. The rules are in shared/connection.ts.
 *
 * A Tor window is a Flecha of its own that is told its proxy as it starts
 * (native-host/privateWindow.ts), where this module only shows how things are (`own` below):
 * the command line binds all a program sends, chrome.proxy only its pages. While normal
 * windows don't go direct, the incognito windows beside them open nothing at all: up to
 * Chromium 159 they don't take a built-in extension's proxy, and from 160 it was never tried.
 *
 * The settings have a key of their own rather than a place in Flecha's state: importing
 * Spaces or a backup replaces that state, and must never put anyone back to direct.
 */
import {
  cleanConnection, cleanProxy, HOLD, hopName, hopsFor, isLoopback, isOnion, isOnionNowhere, needsRelay, ONION_NOWHERE, planFor, proxyConfig, RELAY_HOST, RELAY_KEY_HEADER, routeName, routeState, WINDOW_HOST,
  type ConnectionPlan, type ConnectionSettings, type ConnectionStatus, type Hops, type ProxyConfig, type RelayAnswer, type RouteName, type RouteState, type SavedProxy, type WindowClaim,
} from '../shared/connection';
import type { BrowserState, ConnectionView } from '../shared/types';
import type { HostMethods } from '../native-host/protocol';
import type { Verdict } from './lib/connectionCheck';
import { heldAddress, heldPage, onionOffer } from './lib/held';
import { allowPlainHttp, heldForHttps } from './features/privacy';
import { broadcast, caller, flashIn, handle } from './hub';
import { incognito } from './incognito';
import { askAgain, attachTailscale, beginTailscale, explainTailscale, httpsFailed, isKept, mayAsk, opensIn, plainAddress, tailscaleOn, tailscaleBeside, tailscalePlan, tailscaleProxy, tailscaleRules, tailscaleSaid } from './tailscale';

const SETTINGS_KEY = 'connection';
/** The way the open pages came, to load them again when it changes. */
const PAGES_KEY = 'connectionPages';
/** When macOS was last seen with a proxy of its own set. */
const MAC_PROXY_KEY = 'macProxySeen';
/** In a private window's own Flecha: what the relay gave it. */
const CLAIM_KEY = 'windowClaim';
/** How long Chromium doesn't connect ahead after a page said it has onion links. */
const NEAR_ONION = 15_000;

/** How often a private window's Flecha asks the relay how things are. */
const POLL = 2_000;
/** After the last page that had to go has gone: what it sent as it went is still held, and then forgotten (`leave`). */
const SETTLE = 1_500;
/** A page that hasn't gone by then is named: it may be asking whether to leave. */
const SLOW_TO_GO = 2_000;
/** A host that knows nothing of connections (an older app with this shell) never answers. */
const HOST_ANSWERS = 10_000;
/** A proxy set in macOS comes and goes with a VPN app or a network: for so long it may be back as Flecha starts, before anyone can tell. */
const MAY_BE_BACK = 30 * 24 * 60 * 60_000;
const OLD_HOST = 'Flecha’s helper is older than this version of Flecha. Quit and reopen Flecha.';

/** Session rules: far from the low numbers the features use. */
const RULE_NO_TOR = 9000;
const RULE_ONION_PAGES = 9001;
const RULE_ONION_REFERRER = 9002;
const RULE_HELD = 9003;
const RULE_CHECK = 9004;
const RULE_ONION_FRAMES = 9005;
const RULE_NEW_TABS = 9006;
const OUR_RULES = [RULE_ONION_PAGES, RULE_ONION_REFERRER, RULE_HELD, RULE_ONION_FRAMES, RULE_NEW_TABS];
const EVERY_TYPE = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'] as chrome.declarativeNetRequest.ResourceType[];
const ONION_REGEX = '^(https?|wss?)://[^/?#]*\\.onion\\.?(:[0-9]+)?([/?#]|$)';
const NO_WEBRTC = 'flecha-no-webrtc';

/** What the native host module offers this one. */
export interface ConnectionHost {
  send(plan: ConnectionPlan): void;
  running(): boolean;
  call<K extends keyof HostMethods>(method: K, ...params: Parameters<HostMethods[K]>): Promise<ReturnType<HostMethods[K]>>;
}

export interface ConnectionContext {
  /** Sends every page the new state. */
  broadcastState(): void;
  /** The window a command is for, and its active tab's Chromium tab. */
  here(): { windowId: number; chromeId?: number };
  openSettings(pane: string): void;
  /** Opens an address in a tab of the window in front. */
  open(address: string): void;
  /** Closes Chromium tabs: a pinned one stays in the sidebar, to open again. No other tab opens in their place. */
  closeTabs(tabIds: number[]): Promise<void>;
  /** What a private window's Flecha takes over from this one. */
  preferences(): Partial<BrowserState>;
}

/** Set in a private window's own Flecha. */
interface OwnWindow {
  port: number;
  /** Until its code has been traded for one, nothing opens. */
  password?: string;
  way: string;
  tor: boolean;
  /** What sites see: a Tor relay, or a proxy that is reached through Tor. */
  exit: 'tor' | 'proxy';
  now: RouteState;
}

let settings: ConnectionSettings = cleanConnection(undefined);
let status: ConnectionStatus | undefined;
/** Why the native host isn't there. */
let hostProblem: string | undefined;
let own: OwnWindow | undefined;
let claimed: WindowClaim | undefined;
let host: ConnectionHost | undefined;
let ctx: ConnectionContext | undefined;
/** The relay whose port has been shown to be where pages go. */
let proven: number | undefined;
/** Something else decides about the proxy, or it isn't known that this does. */
let overruled = false;
/** The same of the script that only keeps Tailscale's addresses: they alone stop then. */
let scriptOverruled = false;
/** Whether the rule that keeps onion sites from being asked for has been lifted. */
let onionLifted: boolean | undefined;
/** No window is open: what Chromium keeps for the next start must let nothing out. */
let windowless = false;
/** A way that hides less was chosen: what is open goes first, and until then everything is held (`leave`). */
let leaving: { to: ConnectionSettings; keep: boolean; onion: Set<number>; stuck?: string } | undefined;
/**
 * Pages told to go as their way was changed for them, with their titles, until they have. One that
 * asks "Leave site?" and is let stay keeps the connections it has.
 */
const going = new Map<number, string>();
let goingSince = 0;
const staying = () => (Date.now() - goingSince < SLOW_TO_GO ? undefined : [...going.values()][0]);
function hasGone(tabId: number) {
  const named = staying();
  if (going.delete(tabId) && named) changed();
}
/** Given up when the way changes or the proxy is taken: nobody else is to be asked, nor shown the relay's password. */
let asking = new AbortController();
let answerTimer: ReturnType<typeof setTimeout> | undefined;

/** Whether the native host is asked about macOS's own proxy: until it can't tell. */
let watching = true;
/**
 * Whether direct windows may have a proxy setting (ONION_NOWHERE), which takes the place of
 * macOS's: only while the native host sees that there is none. As Flecha starts, as it was left.
 */
let noMacProxy = false;
let macProxySeen = 0;
let unwatchedTimer: ReturnType<typeof setTimeout> | undefined;
function unwatched() {
  watching = noMacProxy = false;
  void apply();
}
/** The native host is asked, or has gone and may come back: it has a while to say. */
const awaitMacProxy = () => void (unwatchedTimer ??= setTimeout(unwatched, HOST_ANSWERS));
function sawMacProxy(set: boolean | null | undefined) {
  // It hasn't looked yet.
  if (set === undefined) return;
  clearTimeout(unwatchedTimer);
  unwatchedTimer = undefined;
  if (set === null) return void (watching = noMacProxy = false);
  if (set) void chrome.storage.local.set({ [MAC_PROXY_KEY]: (macProxySeen = Date.now()) });
  noMacProxy = Date.now() - macProxySeen > MAY_BE_BACK;
}
/** Whether an extension that is on may set a proxy, a VPN's say: it would find the setting taken. */
const proxyIsWanted = async () => (await chrome.management.getAll()).some(({ id, enabled, permissions }) => enabled && id !== chrome.runtime.id && permissions?.includes('proxy'));

const planOf = (of: ConnectionSettings): ConnectionPlan => ({ ...planFor(of), tailscale: tailscalePlan(), watchMacProxy: watching || undefined });
const plan = () => planOf(settings);
const hops = (): Hops => hopsFor(settings.normal, settings);
/** Incognito windows beside normal ones that don't go direct: they would, so they open nothing. */
const shut = () => incognito && !own && hops().length > 0;
const throughTor = () => own?.tor ?? (!incognito && hops().includes('tor'));
const wayName = () => own?.way ?? routeName(hops(), settings);

const TAKEN: RouteState = { state: 'down', message: 'Another extension, or the way Flecha was started, decides about the proxy, so this can’t. Turn that extension off.' };

/** How these windows are doing. Ready only once a request has been seen to go through the relay. */
function state(): RouteState {
  const way = hops();
  if (own) return overruled ? TAKEN : own.now;
  if (shut()) return { state: 'down', message: `Incognito windows open nothing while normal ones go through ${wayName()}.` };
  if (!way.length || incognito) return { state: 'ready' };
  if (leaving) return leaving.stuck ? { state: 'down', message: leaving.stuck } : { state: 'starting', message: `Taking away what was opened through ${wayName()}` };
  if (hostProblem && !status) return { state: 'down', message: hostProblem };
  if (overruled) return TAKEN;
  const now = routeState(way, status, settings.proxies);
  const stays = staying();
  if (now.state === 'ready' && stays) now.message = `“${stays}” stayed open, and its old connections with it. Close it or load it again`;
  return now.state === 'ready' && proven !== status?.relay?.port ? { state: 'starting' } : now;
}

/**
 * Whether an onion site can open in these windows now, and if not, why. Never where the rest goes
 * another way than Tor: two headers are enough for a site to have Chromium send reports about its
 * page to an address of its choice, past every extension, and learn yours (Reporting API).
 */
function onionState(): RouteState & { off?: boolean } {
  if (throughTor() || shut()) return state();
  return { state: 'down', off: true, message: 'This window doesn’t go through Tor for everything, so the site could find out your address. A Tor window is the safe way to open it.' };
}
const stateFor = (url: string) => (isOnion(url) ? onionState() : state());

// ---- telling Chromium --------------------------------------------------------------------

let applied: string | undefined;

async function setProxy(config: ProxyConfig | undefined) {
  const json = JSON.stringify(config) ?? '';
  if (json === applied) return;
  applied = undefined;
  if (config) await chrome.proxy.settings.set({ value: config as chrome.proxy.ProxyConfig });
  else await chrome.proxy.settings.clear({});
  applied = json;
}

/** Whether it is this extension that decides about a setting. */
const ours = async (setting: { get(details: object): Promise<{ levelOfControl: string }> }) => /by_this/.test((await setting.get({})).levelOfControl);

let nearOnion: ReturnType<typeof setTimeout> | undefined;
/** Whether Chromium's setting that binds WebRTC to the proxy is in force. */
let webrtcBound = false;

/**
 * WebRTC talks around a proxy, and prediction connects ahead of a page: neither while pages take
 * another way. Prediction would also look an onion link up in the DNS as soon as it is pressed,
 * and names a page asks for ahead while the proxy script holds everything else.
 */
async function setLeaks(closed: boolean) {
  const { webRTCIPHandlingPolicy, networkPredictionEnabled } = chrome.privacy.network;
  await Promise.all([
    // Connecting ahead asks no rule, Tailscale's neither.
    closed || nearOnion !== undefined || tailscaleOn() ? networkPredictionEnabled.set({ value: false }) : networkPredictionEnabled.clear({}),
    closed ? webRTCIPHandlingPolicy.set({ value: 'disable_non_proxied_udp' as chrome.privacy.IPHandlingPolicy }) : webRTCIPHandlingPolicy.clear({}),
  ]);
  webrtcBound = closed && (await ours(webRTCIPHandlingPolicy));
}

// A page in front has links to onion sites (features/onionLinks.ts), and says so again while it does.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'flecha:onionLink' || sender.id !== chrome.runtime.id || own) return;
  void chrome.privacy.network.networkPredictionEnabled.set({ value: false, scope: incognito ? 'incognito_session_only' : 'regular' }).catch(() => undefined);
  clearTimeout(nearOnion);
  nearOnion = setTimeout(() => {
    nearOnion = undefined;
    if (incognito) void chrome.privacy.network.networkPredictionEnabled.clear({ scope: 'incognito_session_only' }).catch(() => undefined);
    else void apply();
  }, NEAR_ONION);
});

/** Normal windows' tabs, for the rule that stops all others. */
const knownTabs = new Set<number>();
/**
 * Tabs that came from an onion page: it, or a page with an onion frame, was the last to open in
 * them, or opened them. Flecha's own page in its place changes nothing: it may stand for an
 * address the onion page made up to tell you by, and would open it.
 */
const onionTabs = new Set<number>();
/** Tabs just opened, whose first page that rule may have stopped before they were known. */
const freshTabs = new Set<number>();
/**
 * Whether a tab that isn't known to be a normal window's is stopped. The first page of a new
 * incognito window ("Open Link in Incognito Window") leaves before that window's copy of the
 * shell runs, and this copy never hears of it: to a rule, though, it is a tab nobody knows.
 */
const tabsGated = () => !incognito && !own && hops().length > 0;

/**
 * Rules for every window, since both copies share them. Unless pages go through Tor, nothing asks
 * for an onion site at all: Chromium would look it up in the DNS. And a page of one that is still
 * there from when they did (behind the Back button) gets nothing any more.
 */
async function setRules() {
  const addRules: chrome.declarativeNetRequest.Rule[] = [];
  const rule = (id: number, type: string, condition: object, more: object = {}) =>
    void addRules.push({ id, priority: 100, action: { type: type as chrome.declarativeNetRequest.RuleActionType, ...more }, condition: condition as chrome.declarativeNetRequest.RuleCondition });
  const held = { regexFilter: '^(https?|wss?)://', excludedRequestDomains: ['localhost', '127.0.0.1', '[::1]', RELAY_HOST], resourceTypes: EVERY_TYPE };
  if (own) {
    if (overruled) rule(RULE_HELD, 'block', held);
    return chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: OUR_RULES, addRules });
  }
  await tailscaleRules();
  const way = hops();
  const lifted = status?.tor.state === 'on' && !overruled && !leaving && proven !== undefined && proven === status.relay?.port && way.includes('tor');
  if (lifted !== onionLifted) {
    // Stays between sessions: a link from another app opens before the shell is there, and at times before Chromium has read this (ONION_NOWHERE).
    if (!lifted) rule(RULE_NO_TOR, 'block', { regexFilter: ONION_REGEX, resourceTypes: EVERY_TYPE });
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [RULE_NO_TOR], addRules: addRules.splice(0) });
  }
  if (!way.includes('tor')) {
    rule(RULE_ONION_PAGES, 'block', { initiatorDomains: ['onion'], resourceTypes: EVERY_TYPE });
    // A sandboxed frame in it asks in nobody's name.
    rule(RULE_ONION_FRAMES, 'block', { topDomains: ['onion'], resourceTypes: EVERY_TYPE });
  }
  rule(RULE_ONION_REFERRER, 'modifyHeaders', { initiatorDomains: ['onion'], excludedRequestDomains: ['onion'], resourceTypes: EVERY_TYPE }, { requestHeaders: [{ header: 'referer', operation: 'remove' }] });
  // Not the relay's own address, which has to answer before this is lifted.
  if (way.length && overruled) rule(RULE_HELD, 'block', held);
  if (tabsGated()) rule(RULE_NEW_TABS, 'block', { regexFilter: '^https?://', excludedRequestDomains: ['localhost', '127.0.0.1', '[::1]'], excludedTabIds: [-1, ...knownTabs], resourceTypes: ['main_frame'] });
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: OUR_RULES, addRules });
  onionLifted = lifted;
  await setWebrtc(way.includes('tor') || (way.length > 0 && !webrtcBound) ? ['http://*/*', 'https://*/*'] : ['http://*.onion/*', 'https://*.onion/*']);
}

let ruling = Promise.resolve();
/** One at a time: the last one asked for is the one that stays. */
const rules = () => (ruling = ruling.catch(() => undefined).then(setRules));

function knowTab(tabId: number) {
  if (incognito || own || knownTabs.has(tabId)) return;
  knownTabs.add(tabId);
  freshTabs.add(tabId);
  if (tabsGated()) void rules();
}

/** Pages that get no WebRTC at all (features/noWebrtc.ts). */
async function setWebrtc(matches: string[]) {
  const [have] = await chrome.scripting.getRegisteredContentScripts({ ids: [NO_WEBRTC] });
  if (have?.matches?.join() === matches.join()) return;
  if (have) return chrome.scripting.updateContentScripts([{ id: NO_WEBRTC, matches, js: ['noWebrtc.js'] }]);
  await chrome.scripting.registerContentScripts([
    { id: NO_WEBRTC, matches, js: ['noWebrtc.js'], world: 'MAIN', runAt: 'document_start', allFrames: true, matchOriginAsFallback: true, persistAcrossSessions: false },
  ]);
}

/** Asks the relay something as a page would reach it: an answer proves that this is where pages go. */
async function askRelay(path: string, proving = false): Promise<RelayAnswer | undefined> {
  const password = own ? own.password : status?.relay?.password;
  // Not before it is known to be the relay that answers: the password goes with the question.
  if (!password || (!own && (overruled || !(proving || proven === status?.relay?.port)))) return undefined;
  const answer = await fetch(`http://${RELAY_HOST}${path}`, { headers: { [RELAY_KEY_HEADER]: password }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.any([AbortSignal.timeout(5000), asking.signal]) }).catch(() => undefined);
  return answer?.ok ? ((await answer.json().catch(() => undefined)) as RelayAnswer | undefined) : undefined;
}

async function prove() {
  const port = status?.relay?.port;
  const { signal } = asking;
  if (port === undefined || proven === port) return;
  // Chromium's network process hears of the change a moment after set() returns.
  for (let i = 0; i < 15 && !signal.aborted; i++) {
    const answer = await askRelay('/', true);
    if (signal.aborted) return;
    if (answer?.route === 'normal') return void (proven = port);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
function unprove() {
  proven = undefined;
  asking.abort();
  asking = new AbortController();
}

/** The page check.html opens in a frame: it answers with the address it sees. */
const CHECK_PAGE = 'https://check.torproject.org/api/ip';

/** Runs in that page: what it says, and which addresses WebRTC tells it, if it is there at all. */
async function whatPageSees(): Promise<{ text: string; addresses?: string[] }> {
  const text = document.body?.innerText ?? '';
  if (typeof RTCPeerConnection !== 'function') return { text };
  const addresses: string[] = [];
  const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
  await new Promise<void>((resolve) => {
    peer.onicecandidate = ({ candidate }) => (candidate ? void addresses.push(candidate.candidate) : resolve());
    setTimeout(resolve, 6000);
    peer.createDataChannel('check');
    void peer.createOffer().then((offer) => peer.setLocalDescription(offer));
  });
  peer.close();
  return { text, addresses };
}

/**
 * Whether names are looked up at the far end: a made-up one is asked for, as a page would, and
 * the relay is asked whether the name itself got to it.
 */
async function checkNames(): Promise<Verdict> {
  if (!isRelayed()) return { title: 'Names are looked up from here', detail: 'This computer asks its own DNS, or the one your VPN app sets.' };
  if (state().state !== 'ready') return { title: 'Names aren’t looked up at all now', detail: 'The connection isn’t there, and Flecha asks no one else.', good: true };
  const name = `${crypto.randomUUID()}.invalid`;
  await fetch(`http://${name}/`, { credentials: 'omit', signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
  const arrived = !!(await askRelay(`/why?host=${name}`))?.why;
  return arrived
    ? { title: 'Names are looked up at the far end', detail: `A made-up name was passed on to ${wayName()} as it was. This computer’s DNS wasn’t asked.`, good: true }
    : { title: 'Names may be looked up from here', detail: 'A made-up name didn’t get to Flecha’s relay, so this computer’s DNS may have been asked.', good: false };
}

let applying = Promise.resolve();
/** Brings Chromium in line with the settings and the native host's last word. */
function apply(): Promise<void> {
  // One that fails mustn't keep the next from running.
  applying = applying.then(adjust).catch((err) => console.error('Flecha shell: the connection couldn’t be brought up to date', err));
  return applying;
}
async function adjust() {
  if (incognito || own || !known) return;
  const way = hops();
  /** For Tailscale's network, while pages go direct; it holds the onion names back too. */
  const script = way.length ? undefined : tailscaleProxy(status?.relay?.port);
  try {
    const direct = script ?? (noMacProxy && !(await proxyIsWanted()) ? ONION_NOWHERE : undefined);
    const config = !way.length ? direct : windowless || leaving ? HOLD : proxyConfig(way, status);
    // Another script: what the last one was seen to do says nothing of it.
    if (script && JSON.stringify(script) !== applied) unprove();
    await setProxy(config);
    // Before anything is sent that way, the relay's password above all.
    const lost = !!config && !(await ours(chrome.proxy.settings));
    scriptOverruled = lost && !!script;
    if (lost && way.length) await taken();
    else overruled = false;
    // As it is by now: another choice may have come in between.
    await setLeaks(hops().length > 0);
    if (config && config !== HOLD && config !== ONION_NOWHERE && !lost) await prove();
  } catch (err) {
    console.error('Flecha shell: the connection couldn’t be set', err);
    applied = undefined;
    scriptOverruled = !!script;
    // Not known to be right, so not shown as right, and stopped by a rule as well.
    if (way.length) {
      await chrome.proxy.settings.set({ value: HOLD as chrome.proxy.ProxyConfig }).catch(() => undefined);
      await taken().catch((err) => console.error('Flecha shell: pages couldn’t be closed', err));
    }
  }
  await rules().catch((err) => console.error('Flecha shell: the rules couldn’t be set', err));
  changed();
  await loadAgain();
}

/** Someone else decides about the proxy, or it isn't known that this does: everything stops. */
async function taken() {
  if (overruled) return;
  overruled = true;
  unprove();
  await rules().catch((err) => console.error('Flecha shell: the rules couldn’t be set', err));
  changed();
  await closePeeks();
  await holdPages(await openPages());
  await new Promise((resolve) => setTimeout(resolve, 500));
  await dropReports();
}

/** The proxy a private window's Flecha was started with, if that is still the one: an extension's would beat it. */
const startedWith = (value: unknown) => {
  const { singleProxy, bypassList } = (value as chrome.proxy.ProxyConfig | undefined)?.rules ?? {};
  return bypassList?.includes(WINDOW_HOST) ? singleProxy : undefined;
};
async function checkOwn() {
  const gone = startedWith((await chrome.proxy.settings.get({ incognito })).value)?.port !== own!.port;
  if (gone === overruled) return;
  overruled = gone;
  await rules();
  changed();
}

chrome.proxy.settings.onChange.addListener(({ levelOfControl }) =>
  void begun.then(() => {
    if (own) return checkOwn();
    if (incognito) return;
    // Not in line behind what is being done: that may be waiting for an answer along the very way that was taken.
    if (isRelayed() && !/by_this/.test(levelOfControl)) void taken().catch((err) => console.error('Flecha shell: pages couldn’t be closed', err));
    void apply();
  }),
);

// Someone else took one of these over, or let go of it.
if (!incognito) {
  chrome.privacy.network.webRTCIPHandlingPolicy.onChange.addListener(() => void begun.then(apply));
  for (const event of [chrome.management.onInstalled, chrome.management.onUninstalled, chrome.management.onEnabled, chrome.management.onDisabled]) event.addListener(() => void begun.then(apply));
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.id === undefined) return;
    if (tab.openerTabId !== undefined && onionTabs.has(tab.openerTabId)) onionTabs.add(tab.id);
    void begun.then(() => knowTab(tab.id!));
  });
  chrome.tabs.onReplaced.addListener((added, removed) => {
    knownTabs.delete(removed);
    void begun.then(() => knowTab(added));
  });
  // The setting outlives Flecha: until its shell is there again, pages would go to the port this
  // relay had, where by then anything may be listening. (Quitting at once, ⌘Q leaves no time for it.)
  chrome.windows.onRemoved.addListener(() =>
    void begun.then(async () => {
      if (!hops().length || (await chrome.windows.getAll()).length) return;
      windowless = true;
      await setProxy(HOLD).catch(() => undefined);
    }),
  );
  chrome.windows.onCreated.addListener(() => {
    if (!windowless) return;
    windowless = false;
    void apply();
  });
}

function changed() {
  ctx?.broadcastState();
  broadcast('connection:changed');
}

/** Pages that failed for want of a connection, and where Flecha's own page couldn't say so. */
const failed = new Set<number>();

/**
 * Pages open since before the way changed may still have connections along the old one (a
 * WebSocket, a call): they load again along the new one. Only once it is there, and only when
 * it hides something: going back to direct leaves them be.
 */
async function loadAgain() {
  const way = JSON.stringify(hops());
  if (state().state !== 'ready') return;
  const before = ((await chrome.storage.session.get(PAGES_KEY)) as Record<string, string>)[PAGES_KEY];
  if (before !== way) await chrome.storage.session.set({ [PAGES_KEY]: way });
  await reloadPages(before !== undefined && before !== way && way !== '[]' ? undefined : failed);
  failed.clear();
}

/** Loads every web page again, or only those in `among`. Not one asleep: it has no connection, and takes the new way when it wakes. */
async function reloadPages(among?: Set<number>) {
  if (among && !among.size) return;
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id === undefined || !/^https?:/.test(tab.url ?? '') || isLoopback(tab.url) || tab.discarded || (among && !among.has(tab.id))) continue;
    void chrome.tabs.reload(tab.id).catch(() => undefined);
  }
}

// ---- settings, and the native host -------------------------------------------------------------

/** Has the native host do as the settings say. */
function replan() {
  const next = plan();
  if (!host) return;
  // It closes when nothing needs it: what it last said was of a relay that went with it.
  if (status && !host.running()) {
    status = undefined;
    unprove();
    tailscaleSaid(undefined);
  }
  // Direct waits for nobody.
  if (!needsRelay(next)) {
    hostProblem = undefined;
    void apply();
    if (next.watchMacProxy) awaitMacProxy();
    else if (!status && !next.tailscale) return;
  } else if (!hops().length) void apply(); // The network's addresses fail until the relay is there, rather than go out by themselves.
  clearTimeout(answerTimer);
  if (needsRelay(next)) answerTimer = setTimeout(() => gone(OLD_HOST), HOST_ANSWERS);
  try {
    host.send(next);
  } catch (err) {
    gone(err instanceof Error ? err.message : String(err));
  }
}

function gone(why: string) {
  clearTimeout(answerTimer);
  if (!status && hostProblem === why) return;
  status = undefined;
  tailscaleSaid(undefined);
  if (watching && !hops().length) awaitMacProxy();
  unprove();
  hostProblem = needsRelay(plan()) ? why : undefined;
  void apply();
}

/** For nativeHost.ts, which owns the port. */
export const hostEvents = {
  /** What the host should be doing, to tell a new one; undefined when nothing needs it. */
  plan: () => (needsRelay(plan()) || status?.windows || tailscalePlan() || watching ? plan() : undefined),
  status(next: ConnectionStatus) {
    clearTimeout(answerTimer);
    if (next.relay?.port !== status?.relay?.port) unprove();
    status = next;
    hostProblem = undefined;
    tailscaleBeside(next.macProxy ?? undefined);
    if (next.tailscale) tailscaleSaid(next.tailscale);
    if (watching) sawMacProxy(next.macProxy);
    void apply();
  },
  gone,
};

/** Something only the regular copy can do. */
const inRegular = (command: string) => void chrome.flechaPrivate?.runInRegularProfile?.(`hub:${command}`).catch(() => undefined);

/** A web page's address, or that of one a page made itself: a blob, a blank window it writes in. This computer's own go along no way. */
const isPage = (url = '') => url === 'about:blank' || (/^(blob:)?https?:/i.test(url) && !isLoopback(url.replace(/^blob:/i, '')));
/** The one a tab is on its way to, or else shows. */
const pageOf = ({ url, pendingUrl }: chrome.tabs.Tab) => [pendingUrl, url].find(isPage);
const openPages = async () => (await chrome.tabs.query({})).filter((tab) => pageOf(tab) !== undefined);

/** Has Flecha's own page wait in the place of these. */
const holdPages = (tabs: chrome.tabs.Tab[]) =>
  Promise.all(tabs.map((tab) => chrome.tabs.update(tab.id!, { url: /^http/i.test(pageOf(tab)!) ? heldPage(pageOf(tab)!) : 'chrome://newtab/' }).catch(() => undefined)));

/** What Peek shows is no tab, so nothing above sees it: it closes, whatever it is. */
const closePeeks = async () => Promise.all((await chrome.windows.getAll()).map(({ id }) => chrome.flechaPrivate?.closePeek?.(id).catch(() => undefined)));

/**
 * Forgets what pages still had to report: reports wait up to a minute, and leave past every rule.
 * (Of the history and the cache only what is younger than now goes; of reports, and of pages
 * behind the Back button, everything.)
 */
const dropReports = () => chrome.browsingData.remove({ since: Date.now() }, { history: true, cache: true });

/** Whether a page is an onion site's, or has one in it. */
async function hasOnion(tab: chrome.tabs.Tab) {
  if ([tab.url, tab.pendingUrl].some((url = '') => url === 'about:blank' || isOnion(url.replace(/^blob:/i, '')))) return true;
  return !!(await chrome.webNavigation.getAllFrames({ tabId: tab.id! }).catch(() => null))?.some((frame) => isOnion(frame.url));
}

/**
 * Leaves a way for one that hides less. Everything is held by now; the pages opened along it go,
 * or, kept, only the onion ones and those with an onion frame; and it goes on when the last of
 * them has gone, however long that takes: one that is still there can have Chromium report to it
 * directly (`onionState`). Their tabs close, whatever they show by then. False when another
 * choice took over meanwhile, or when it can't be finished, which `stuck` then says.
 */
async function leave(mine: NonNullable<typeof leaving>): Promise<boolean> {
  const told = new Set<number>();
  const before = new Set((await chrome.tabs.query({})).map(({ id }) => id!));
  const pages = async () => {
    const open = await openPages();
    return mine.keep ? (await Promise.all(open.map(async (tab) => (fromOnion(tab.id!) || (await hasOnion(tab)) ? [tab] : [])))).flat() : open;
  };
  const fromOnion = (id: number) => mine.onion.has(id) || onionTabs.has(id);
  const say = (stuck: string | undefined) => {
    if (stuck === mine.stuck) return false;
    mine.stuck = stuck;
    changed();
    return false;
  };
  const since = Date.now();
  // Quiet for a while: one that was still loading may come yet, and what the last sent as it went is held too.
  for (let quiet = Date.now(); Date.now() - quiet < SETTLE; ) {
    const left = await pages();
    if (left.length) quiet = Date.now();
    await holdPages(left.filter(({ id }) => !told.has(id!)));
    for (const { id } of left) told.add(id!);
    const stuck = left.length && Date.now() - since > SLOW_TO_GO ? `“${(left[0].title || new URL(pageOf(left[0])!).host).slice(0, 60)}” is still open. Close it, or answer what it asks` : undefined;
    say(stuck);
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (leaving !== mine) return false;
  }
  await closePeeks();
  try {
    await dropReports();
  } catch (err) {
    console.error('Flecha shell: the reports couldn’t be dropped', err);
    return say('What these pages still had to report can’t be dropped, and would leave with your address');
  }
  if (leaving !== mine) return false;
  // The ones that only waited too, unless kept: they would open by themselves, directly. Not what you opened since.
  const isLeft = ({ id, url }: chrome.tabs.Tab) => told.has(id!) || fromOnion(id!) || (!mine.keep && before.has(id!) && !!heldAddress(url));
  const closing = (await chrome.tabs.query({})).filter(isLeft).map(({ id }) => id!);
  try {
    if (closing.length) await ctx?.closeTabs(closing);
    for (let i = 0; (await chrome.tabs.query({})).some(({ id }) => closing.includes(id!)); i++) {
      if (i === 30) throw new Error('some tabs are still there');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (err) {
    console.error('Flecha shell: the tabs couldn’t be closed', err);
    return say('Some of these tabs can’t be closed, and would open directly. Close them yourself');
  }
  return leaving === mine;
}

/** A choice's way with what decides where it leads: not a proxy's name, nor the ones beside it. */
const wayOf = (from: ConnectionSettings) => JSON.stringify(hopsFor(from.normal, from).map((hop) => ({ ...from.proxies.find(({ id }) => id === hop), hop, name: undefined })));
/** Whether pages opened along one way would show more along the other. */
function exposes(from: ConnectionSettings, to: ConnectionSettings) {
  const [before, after] = [hopsFor(from.normal, from), hopsFor(to.normal, to)];
  return before.length > 0 && (!after.length || (before.includes('tor') && !after.includes('tor')));
}
/** For the question Settings asks before that: undefined when there is nothing to ask. */
async function exposed(next: Partial<ConnectionSettings>) {
  const to = cleanConnection({ ...settings, ...next });
  if (!exposes(settings, to)) return undefined;
  const waiting = (await chrome.tabs.query({})).filter(({ url }) => heldAddress(url));
  const pages = (await openPages()).length + waiting.length;
  const after = hopsFor(to.normal, to);
  return pages ? { pages, through: wayName(), shown: after.length ? `${hopName(after.at(-1)!, to)}’s address` : 'your address' } : undefined;
}

/** Everything held from the first moment, incognito windows too, and nothing around the proxy. */
const hold = () => Promise.all([setLeaks(true), rules(), setProxy(HOLD)]).then(closePeeks).catch((err) => console.error('Flecha shell: pages couldn’t be held', err));

/** `again`: a password is new, although nothing else may be. `keep`: pages the new way would expose stay. */
async function saveSettings(next: Partial<ConnectionSettings>, { again = false, keep = leaving?.keep ?? false } = {}) {
  const to = cleanConnection({ ...(leaving?.to ?? settings), ...next });
  const interrupted = leaving;
  const left = exposes(settings, to);
  leaving = undefined;
  if (left) {
    // Known before anything is cut: that is when such a page would send its tab somewhere of its own.
    const mine = (leaving = { to, keep, onion: new Set([...onionTabs, ...(interrupted?.onion ?? [])]) });
    unprove();
    await hold();
    changed();
    // It cuts what is still open along the old way.
    try {
      host?.send(planOf(to));
    } catch {
      // Not there: neither is the way.
    }
    if (!(await leave(mine))) return;
    leaving = undefined;
  }
  const another = wayOf(settings) !== wayOf(to);
  const planned = again || another || !!interrupted || JSON.stringify(planOf(to)) !== JSON.stringify(plan());
  settings = to;
  if (another || again || interrupted) {
    unprove();
    if (hops().length) await hold();
    // Their connections go on along the old way for as long as they are open.
    if (hops().length && another) {
      const open = (await openPages()).filter((tab) => !tab.discarded);
      goingSince = Date.now();
      for (const tab of open) going.set(tab.id!, (tab.title || new URL(pageOf(tab)!).host).slice(0, 60));
      await holdPages(open);
      setTimeout(() => going.size && changed(), SLOW_TO_GO + 50);
    }
  }
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  if (planned) replan();
  changed();
}

// ---- private windows ------------------------------------------------------------------------------

/** A window of its own that goes through Tor, or the way normal windows do, and keeps nothing. */
async function newWindow(route: RouteName, url?: string) {
  // One more in the same session.
  if (own) return void (url ? ctx?.open(url) : await chrome.windows.create({ incognito: true, focused: true }));
  if (incognito) return inRegular(`${route === 'tor' ? 'newTorWindow' : 'newPrivateWindow'} ${url ?? ''}`);
  const { windowId } = ctx!.here();
  if (route === 'normal' && !hops().length) return flashIn(windowId, 'Normal windows go direct now, so a private one would too. Try New Tor Window');
  if (route === 'tor') {
    const tools = await host?.call('findConnectionTools').catch(() => undefined);
    // Settings says how to get one.
    if (tools && !tools.tor) return ctx!.openSettings('connection');
  }
  flashIn(windowId, 'Opening a private window…');
  try {
    // There may not have been a Tor before.
    watching = true;
    // It starts Tor for the window by itself; it only has to know the proxies and their order.
    host!.send(plan());
    await host!.call('openWindow', { route, url, preferences: ctx!.preferences() });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    flashIn(windowId, /^No method/.test(why) ? OLD_HOST : why);
  }
}

/** New circuits for everything; a private window also makes way for a new one, with nothing of this one. */
async function newIdentity() {
  const { windowId } = ctx!.here();
  if (!(await askRelay('/identity'))) return flashIn(windowId, 'There is no Tor connection to renew');
  if (own) return flashIn(windowId, 'Starting over in a new window…');
  flashIn(windowId, 'New circuits. Cookies and logins stay');
  await reloadPages();
}

async function newCircuit() {
  const { windowId, chromeId } = ctx!.here();
  const tab = chromeId === undefined ? undefined : await chrome.tabs.get(chromeId).catch(() => undefined);
  const address = tab?.url ?? '';
  if (!/^https?:/.test(address) || !throughTor()) return flashIn(windowId, 'This page isn’t going through Tor');
  if (!(await askRelay(`/circuit?host=${encodeURIComponent(new URL(address).hostname)}`))) return flashIn(windowId, 'There is no Tor connection to renew');
  await chrome.tabs.reload(tab!.id!);
}

// ---- pages that can't open ---------------------------------------------------------------------------

/** Where to send a tab for an address: there, or to the page that waits for the connection, or says why not here. */
export function addressFor(address: string, chromeId?: number): string {
  if (isKept(address) && !opensIn(chromeId, address)) return heldPage(address);
  if (!/^https?:/i.test(address) || isLoopback(address)) return address;
  if (stateFor(address).state === 'ready') return address;
  return heldPage(address);
}
/** The same for a tab that is about to be opened: it has to be known before its first page. */
export const addressForNewTab = (address: string) => (isKept(address) || (tabsGated() && /^https?:/i.test(address) && !isLoopback(address)) ? heldPage(address) : addressFor(address));
export { heldAddress };

/** What Flecha's own page says in place of one that didn't open (heldPage.ts). */
async function explain(address: string, chromeId: number | undefined) {
  await ruling.catch(() => undefined);
  const tailscale = await explainTailscale(address, chromeId);
  if (tailscale) {
    await ruling.catch(() => undefined);
    const why = tailscale.why === 'ready' && proven !== undefined ? (await askRelay(`/why?host=${encodeURIComponent(new URL(address).hostname)}`))?.why : undefined;
    return { state: tailscale.why === 'ready' || tailscale.why === 'starting' ? tailscale.why : 'down', off: false, why, through: 'Tailscale', onion: false, shut: false, privateWindow: false, tailscale };
  }
  const now = stateFor(address);
  const why = now.state === 'ready' ? (await askRelay(`/why?host=${encodeURIComponent(new URL(address).hostname)}`))?.why : now.message;
  return { state: now.state, off: 'off' in now && !!now.off, progress: now.progress, why, through: wayName(), onion: isOnion(address), shut: shut(), privateWindow: !!own };
}

/**
 * Requests of incognito windows that must not go out: everything while they are shut, and onion
 * sites always, which would be looked up in the DNS. Until the settings are known, nothing goes:
 * the tabs it stopped then load again, if they may.
 */
const early = new Set<number>();
if (incognito) {
  chrome.webRequest.onBeforeRequest.addListener(
    // Flecha's own pages, which say why, go through here too.
    ({ url, tabId }) => {
      if (own || !/^(http|ws)s?:/i.test(url)) return { cancel: false };
      if (isKept(url)) return { cancel: true };
      if (isLoopback(url)) return { cancel: false };
      if (!known) early.add(tabId);
      return { cancel: !known || shut() || isOnion(url) };
    },
    { urls: ['<all_urls>'] },
    ['blocking'],
  );
}

/** What Chromium calls it when the relay, or the way to it, is at fault. */
const NO_WAY = /ERR_(MANDATORY_PROXY|PROXY_|TUNNEL_|SOCKS_|EMPTY_RESPONSE|UNEXPECTED_PROXY|NO_SUPPORTED_PROXIES)/;
/** Pages of Tailscale's network that were stopped as they were let in, by tab. */
const twice = new Map<number, string>();
/** An address that is kept to some tabs didn't open: Flecha's page says why, or goes on to it now that the tab is known. */
async function keptBack(tabId: number, url: string, error: string) {
  const stopped = /BLOCKED_BY_CLIENT/.test(error);
  if (stopped) {
    // Not by Flecha's rules, when it may open and https failed, or it is stopped again: Chromium asks before
    // it opens a site without https, in a window over an empty page. It doesn't for a device's short name.
    if (opensIn(tabId, url) && (twice.get(tabId) === url || httpsFailed(tabId, url))) {
      const plain = plainAddress(url);
      return void (plain && (await chrome.tabs.update(tabId, { url: plain }).catch(() => undefined)));
    }
    twice.set(tabId, url);
    setTimeout(() => twice.delete(tabId), 5000);
  } else {
    await askAgain();
    if (opensIn(tabId, url) && !NO_WAY.test(error)) return;
  }
  await chrome.tabs.update(tabId, { url: heldPage(url, !stopped && opensIn(tabId, url) ? 'failed' : undefined) }).catch(() => undefined);
}
chrome.webNavigation.onErrorOccurred.addListener(async ({ tabId, frameId, url, error }) => {
  if (frameId !== 0 || !/^https?:/.test(url) || /ERR_ABORTED/.test(error)) return;
  await begun;
  const from = asked.get(tabId) ?? url;
  const upgraded = from !== url && from.replace(/^http:/i, 'https:') === url;
  const blocked = /BLOCKED_BY_CLIENT/.test(error);
  if (isKept(url) && (blocked || !upgraded)) return keptBack(tabId, upgraded ? from : url, error);
  // (In a private window this computer's own go to the relay like the rest, which refuses them.)
  if (isLoopback(url) && !own) return;
  const onion = isOnion(url);
  if (heldForHttps(from)) return holdForHttps(tabId, from);
  // Chromium tried https by itself, and goes on to the address as it was asked for, unless a rule stopped it.
  if (upgraded && !(onion && blocked && !onionLifted)) return;
  // Stopped as a tab nobody knew yet.
  if (blocked && tabsGated() && !overruled && freshTabs.delete(tabId)) {
    await ruling.catch(() => undefined);
    return void (await chrome.tabs.update(tabId, { url }).catch(() => undefined));
  }
  // Without https, Chromium turns an onion site down like any other. A Tor window doesn't (privateWindow.ts).
  if (onion && onionLifted && blocked) return void (await chrome.tabs.update(tabId, { url: heldPage(url, 'onion') }).catch(() => undefined));
  if (!(onion || (shut() && blocked) || (isRelayed() && (NO_WAY.test(error) || (overruled && blocked))))) return;
  failed.add(tabId);
  await chrome.tabs.update(tabId, { url: heldPage(upgraded ? from : url, stateFor(url).state === 'ready' ? 'failed' : undefined) }).catch(() => undefined);
});
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
  if (isOnion(url.replace(/^blob:/i, ''))) onionTabs.add(tabId);
  else if (frameId === 0 && /^https?:/i.test(url)) onionTabs.delete(tabId);
  if (frameId !== 0) return;
  hasGone(tabId);
  clearTimeout(httpsLate.get(tabId));
  freshTabs.delete(tabId);
  // Flecha's page took over: it waits by itself.
  if (heldAddress(url)) failed.delete(tabId);
  const offer = offers.get(tabId);
  if (offer && offer.page !== url.split('#')[0]) offers.delete(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  failed.delete(tabId);
  offers.delete(tabId);
  asked.delete(tabId);
  knownTabs.delete(tabId);
  freshTabs.delete(tabId);
  onionTabs.delete(tabId);
  hasGone(tabId);
  clearTimeout(httpsLate.get(tabId));
});

/** The address each tab was last sent to, before Chromium or a rule made https of it. */
const asked = new Map<number, string>();
chrome.webNavigation.onBeforeNavigate.addListener(({ tabId, frameId, url }) => {
  if (frameId !== 0) return;
  asked.set(tabId, url);
  watchHttps(tabId, url);
});

/** Many a site without https doesn't say no: it doesn't answer. */
const HTTPS_ANSWERS = 6_000;
const httpsLate = new Map<number, ReturnType<typeof setTimeout>>();
function watchHttps(tabId: number, url: string) {
  clearTimeout(httpsLate.get(tabId));
  if (heldForHttps(url)) httpsLate.set(tabId, setTimeout(() => holdForHttps(tabId, url), HTTPS_ANSWERS * (isRelayed() ? 4 : 1)));
}
/** HTTPS Only, and this site has none: asks first. */
function holdForHttps(tabId: number, address: string) {
  clearTimeout(httpsLate.get(tabId));
  void chrome.tabs.update(tabId, { url: heldPage(address, 'https') }).catch(() => undefined);
}

// ---- the relay's password ----------------------------------------------------------------------------

const answered = new Set<string>();
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details.isProxy || details.challenger.host !== '127.0.0.1') return void callback?.({});
    void begun.then(() => {
      const relay = own ? { port: own.port, password: own.password } : status?.relay;
      // Another proxy on this computer, macOS's or an extension's: Chromium, or that extension, answers it.
      if (relay?.port !== details.challenger.port) return callback?.({});
      // Asked twice for one request: the password isn't the relay's, or it isn't the relay.
      if (!relay.password || answered.has(details.requestId)) return callback?.({ cancel: true });
      answered.add(details.requestId);
      if (answered.size > 500) answered.delete(answered.values().next().value!);
      callback?.({ authCredentials: { username: 'flecha', password: relay.password } });
    });
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking'],
);

// ---- onion versions, and what is kept of onion sites ---------------------------------------------------

/** Pages that named their onion version (Onion-Location), by Chromium tab. */
const offers = new Map<number, { page: string; onion: string }>();
chrome.webRequest.onHeadersReceived.addListener(
  ({ tabId, url, responseHeaders }) => {
    const onion = onionOffer(url, responseHeaders?.find((h) => h.name.toLowerCase() === 'onion-location')?.value);
    if (onion) offers.set(tabId, { page: url.split('#')[0], onion });
    return undefined;
  },
  { urls: ['https://*/*'], types: ['main_frame'] },
  ['responseHeaders'],
);
// An onion site gets no service worker (features/noWebrtc.ts), should a page find a way around that.
chrome.webRequest.onBeforeSendHeaders.addListener(
  ({ requestHeaders }) => ({ cancel: !!requestHeaders?.some(({ name }) => /^service-worker$/i.test(name)) }),
  { urls: ['http://*.onion/*', 'https://*.onion/*'] },
  ['blocking', 'requestHeaders', 'extraHeaders'],
);
// The history keeps no onion site you open, nor what is made from it; nor the pages that only
// waited in their place. (Cookies and site data are kept under a site's name, as any site's.)
if (!incognito) chrome.history.onVisited.addListener(({ url }) => void (url && (heldAddress(url) || isOnion(url)) && chrome.history.deleteUrl({ url })));

// ---- starting ------------------------------------------------------------------------------------------

/** Whether `begin` has got as far as knowing which way these windows may go. */
let known = false;

async function begin() {
  const { value } = await chrome.proxy.settings.get({ incognito });
  const started = startedWith(value);
  if (started) {
    own = { port: started.port ?? 0, way: 'Tor', tor: true, exit: 'tor', now: { state: 'starting' } };
    known = true;
    return claim();
  }
  settings = cleanConnection(((await chrome.storage.local.get(SETTINGS_KEY)) as Record<string, Partial<ConnectionSettings> | undefined>)[SETTINGS_KEY]);
  await beginTailscale();
  macProxySeen = Number(((await chrome.storage.local.get(MAC_PROXY_KEY)) as Record<string, number | undefined>)[MAC_PROXY_KEY]) || 0;
  noMacProxy = isOnionNowhere(value as ProxyConfig | undefined);
  known = true;
  if (incognito) {
    if (!shut()) for (const tabId of early) if (tabId >= 0) void chrome.tabs.reload(tabId).catch(() => undefined);
    return;
  }
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id === undefined) continue;
    knownTabs.add(tab.id);
    if (throughTor() && (await hasOnion(tab))) onionTabs.add(tab.id);
  }
  // The last run's relay went with it: held until there is a new one.
  if (hops().length) {
    await setProxy(HOLD).catch((err) => console.error('Flecha shell: the connection couldn’t be held', err));
    overruled = !(await ours(chrome.proxy.settings).catch(() => false));
  }
  // Without them the sidebar starts all the same, and what is held stays held.
  await rules().catch((err) => console.error('Flecha shell: the rules couldn’t be set', err));
}

/**
 * A blank tab in place of the one a private window was started on, before the rest of the shell
 * sees either. Not that same tab made blank: Chromium warns over it, and over no other, of the
 * switches that keep the window's traffic on its way (`--host-resolver-rules`, `--gaia-url`), and
 * the warning stays until the tab closes.
 */
async function leaveStart(tabId: number, windowId: number, start: string) {
  try {
    await chrome.tabs.create({ windowId, active: true });
    await chrome.tabs.remove(tabId);
  } catch {
    // With its warning, then.
    await chrome.tabs.update(tabId, { url: 'chrome://newtab/' }).catch(() => undefined);
  }
  for (let i = 0; i < 20 && (await chrome.tabs.get(tabId).catch(() => undefined))?.url?.startsWith(start); i++) await new Promise((resolve) => setTimeout(resolve, 50));
}

/**
 * A private window's own Flecha asks the relay for its password. What it was started on says
 * which window it is, and isn't a secret: the relay looks at which program asks.
 */
async function claim() {
  const read = async () => ((await chrome.storage.session.get(CLAIM_KEY)) as Record<string, WindowClaim | undefined>)[CLAIM_KEY];
  claimed = await read();
  const start = `http://${WINDOW_HOST}/#`;
  for (let i = 0; !claimed && i < 100; i++) {
    // Only the incognito copy sees the tab it was started on; the other one waits for it.
    const tab = incognito ? (await chrome.tabs.query({})).find((t) => (t.pendingUrl || t.url)?.startsWith(start)) : undefined;
    if (tab?.id !== undefined) {
      const window = (tab.pendingUrl || tab.url)!.slice(start.length);
      for (let j = 0; !claimed && j < 5; j++) {
        const answer = await fetch(`http://${RELAY_HOST}/claim?window=${encodeURIComponent(window)}`, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
        claimed = answer?.ok ? ((await answer.json().catch(() => undefined)) as WindowClaim | undefined) : undefined;
      }
      if (claimed) await chrome.storage.session.set({ [CLAIM_KEY]: claimed });
      await leaveStart(tab.id, tab.windowId, start);
      if (claimed) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    claimed ??= await read();
  }
  if (!claimed) return void (own!.now = { state: 'down', message: 'This window lost touch with the Flecha that opened it. Close it and open a new one.' });
  own!.password = claimed.password;
  await poll();
  if (incognito && own!.tor) await setWebrtc(['http://*/*', 'https://*/*']).catch((err) => console.error('Flecha shell: WebRTC stays, bound by Chromium’s setting', err));
  setInterval(() => void poll(), POLL);
}

async function poll() {
  const before = JSON.stringify(own);
  await checkOwn();
  // With how many windows are left: when none is, the native host ends this Flecha.
  const answer = await askRelay(`/?windows=${(await chrome.windows.getAll()).length}&copy=${incognito ? 'private' : 'normal'}`);
  if (answer) Object.assign(own!, { way: answer.way, tor: answer.tor, exit: answer.exit, now: { state: answer.state, progress: answer.progress, message: answer.message } });
  else own!.now = { state: 'down', message: 'The Flecha that opened this window has quit, and the connection with it.' };
  if (JSON.stringify(own) !== before) changed();
}

/** Resolves once pages can't go a way they shouldn't: nothing opens one before. */
export const begun = begin().catch((err) => console.error('Flecha shell: the connection couldn’t start', err));

chrome.windows.onRemoved.addListener(() => void (own?.password && poll()));
if (incognito) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (own || area !== 'local' || !changes[SETTINGS_KEY]) return;
    const before = shut();
    settings = cleanConnection(changes[SETTINGS_KEY].newValue as Partial<ConnectionSettings>);
    changed();
    // What is open here goes on along the old way: loaded again, it stops.
    if (shut() && !before) void reloadPages();
  });
}

/** A private window's Flecha has no state of its own: it begins with your preferences. */
export const windowPreferences = () => (own ? ((claimed?.preferences ?? {}) as Partial<BrowserState>) : undefined);

const webPage = (url: unknown) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : undefined);

/** Settings and the sidebar's side; the background calls it once its windows are there. */
export function registerConnection(context: ConnectionContext) {
  ctx = context;
  handle({
    newTorWindow: (url?: string) => newWindow('tor', webPage(url)),
    /** The way normal windows go, for incognito ones, which can't. */
    newPrivateWindow: (url?: string) => newWindow('normal', webPage(url)),
    newIdentity: () => newIdentity(),
    newCircuit: () => newCircuit(),
    openOnionVersion: async () => {
      const { chromeId } = ctx!.here();
      const offer = chromeId === undefined ? undefined : offers.get(chromeId);
      if (!offer) return;
      if (throughTor()) await chrome.tabs.update(chromeId!, { url: addressFor(offer.onion) });
      else await newWindow('tor', offer.onion);
    },
    /** The held page's own button: its tab isn't on the site. */
    'connection:circuitFor': (address: string) => askRelay(`/circuit?host=${encodeURIComponent(new URL(String(address)).hostname)}`).then(() => undefined),
    'connection:plainHttp': (address: string) => allowPlainHttp(String(address)),
    retryConnection: () => (own ? poll() : incognito ? undefined : leaving ? saveSettings({}) : replan()),
    'connection:explain': (address: string) => explain(String(address), caller()?.tabId),
    checkConnection: async () => {
      // The site doesn't want to be in a frame of others; this lifts it for that one page.
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [RULE_CHECK],
        addRules: [
          {
            id: RULE_CHECK,
            action: { type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType, responseHeaders: [{ header: 'x-frame-options', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation }] },
            condition: { urlFilter: `|${CHECK_PAGE}|`, initiatorDomains: [chrome.runtime.id], resourceTypes: ['sub_frame' as chrome.declarativeNetRequest.ResourceType] },
          },
        ],
      });
      const page = chrome.runtime.getURL('check.html');
      const open = (await chrome.tabs.query({})).find((tab) => tab.url?.startsWith(page));
      if (open?.id === undefined) return void (await chrome.windows.create({ url: page, type: 'popup', width: 560, height: 520 }));
      await chrome.windows.update(open.windowId, { focused: true });
    },
    'connection:route': () => ({ ...state(), name: wayName(), relayed: isRelayed(), tor: own ? own.exit === 'tor' : hops().at(-1) === 'tor' }),
    'connection:dns': () => checkNames(),
    /** What a page finds out, asked in the one check.html has in a frame: its text, and the addresses WebRTC gave it. */
    'connection:page': async () => {
      const tabId = caller()?.tabId;
      const frame = tabId === undefined ? undefined : (await chrome.webNavigation.getAllFrames({ tabId }))?.find((f) => f.url === CHECK_PAGE);
      if (!frame) return undefined;
      const [result] = await chrome.scripting.executeScript({ target: { tabId: tabId!, frameIds: [frame.frameId] }, world: 'MAIN', func: whatPageSees }).catch(() => []);
      return result?.result;
    },
    'connection:get': async () => {
      const tools = await host?.call('findConnectionTools').catch(() => undefined);
      return { settings: leaving?.to ?? settings, state: state(), tor: status?.tor, problems: status?.problems ?? {}, tools, hostProblem };
    },
    /** What the new way would show of the pages open now, to ask about them first. */
    'connection:exposes': (next: Partial<ConnectionSettings>) => exposed(next),
    /** `keep`: the pages opened along the old way stay. Unless it is said, they go. */
    'connection:set': (next: Partial<ConnectionSettings>, keep?: boolean | null) => {
      // Proxies are saved one by one, with their secret.
      const { proxies, ...rest } = next ?? {};
      return saveSettings(rest, { keep: keep ?? undefined });
    },
    'connection:saveProxy': async (raw: Partial<SavedProxy>, said?: string | null, keep?: boolean | null) => {
      // Not said, it stays as it is: a page's message has null for that.
      const secret = said ?? undefined;
      const before = settings.proxies.find((p) => p.id === raw?.id);
      const proxy = cleanProxy({ ...raw, id: before?.id ?? crypto.randomUUID(), hasSecret: secret === undefined ? before?.hasSecret : !!secret });
      if (!proxy) throw new Error('The address or port isn’t right');
      if (secret !== undefined && (secret || before?.hasSecret)) await host!.call('setProxySecret', proxy.id, secret || undefined);
      await saveSettings({ proxies: before ? settings.proxies.map((p) => (p.id === proxy.id ? proxy : p)) : [...settings.proxies, proxy] }, { again: secret !== undefined, keep: keep ?? undefined });
      return proxy.id;
    },
    'connection:removeProxy': async (id: string) => {
      const used = [settings.normal, settings.torThrough].includes(id);
      // Taking away the way pages go isn't a wish for them to go direct.
      if (used) throw new Error('This proxy is in use. Choose another connection first.');
      await host?.call('setProxySecret', id).catch(() => undefined);
      await saveSettings({ proxies: settings.proxies.filter((p) => p.id !== id) });
    },
  });
  if (own && incognito && claimed?.url) ctx.open(claimed.url);
  return {
    /** Once the native host module is there (the regular copy only). */
    attach(next: ConnectionHost) {
      // In a private window's Flecha everything was settled as it started: its rules would only undo that.
      if (own) return;
      host = next;
      attachTailscale({
        way: () => ({ ...state(), tor: throughTor(), relayed: hops().length > 0, name: wayName() }),
        relay: () => ({
          there: proven !== undefined && proven === status?.relay?.port && !!status.tailscale,
          problem: scriptOverruled ? TAKEN.message : status ? undefined : hostProblem,
        }),
        call: (method, ...params) => next.call(method, ...params),
        rules,
        replan,
      });
      replan();
    },
  };
}

/** For the sidebar: the way this window's pages go, or nothing when there is nothing to say. */
export function connectionView(address: string | undefined, chromeId: number | undefined): ConnectionView | undefined {
  const relayed = isRelayed() || shut();
  // Beside a proxy's own window there is no Tor to open it with.
  const offer = chromeId !== undefined && settings.offerOnion && !isOnion(address) && (throughTor() || !own) ? offers.get(chromeId)?.onion : undefined;
  if (!relayed && !offer) return undefined;
  const now = state();
  return {
    kind: !relayed ? 'direct' : throughTor() ? 'tor' : 'proxy',
    name: wayName(),
    state: now.state,
    progress: now.progress,
    message: now.message,
    privateWindow: !!own,
    shut: shut(),
    onionVersion: offer,
  };
}

/** Whether this Flecha is a private window's own. */
export const inPrivateFlecha = () => !!own;
/** The same, and through Tor. */
export const inTorWindow = () => !!own?.tor;

/** Whether pages take another way than direct: what leaves Flecha (Safari, say) wouldn't. */
export const isRelayed = () => !!own || (!incognito && hops().length > 0);

/** The way pages take, if it is another than direct, for what would leave Flecha without it: a download of the native host's, another app. */
export const otherWay = () => (isRelayed() || shut() ? wayName() : undefined);

/**
 * Whether Flecha may fetch a site's icon by itself. Never an onion site's, and through Tor not
 * at all: asking every pinned site at once would tie them together.
 */
export const mayFetchIcon = (host: string) => !isOnion(`https://${host}/`) && mayAsk(host) && !throughTor() && state().state === 'ready';
