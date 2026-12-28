/**
 * Tailscale in some Spaces and tabs only (Settings › Connection): the addresses of the person's
 * network, and those they add by hand, open where they are allowed and are refused in the rest
 * of Flecha. The rules are in shared/tailnet.ts and lib/tailnetRules.ts; connection.ts, whose
 * proxy and native host this uses, calls it.
 *
 * The rules aren't enough by themselves: Chromium opens a first page before it has read them, and
 * never applies them to another extension. So a proxy script, which holds from the first request
 * on and for everyone, sends the network's addresses to the relay, and that ends with Flecha.
 *
 * What is allowed has a key of its own, not a place in Flecha's state: importing Spaces or a
 * backup replaces that state, and mustn't open the network to anyone.
 */
import type { RouteState } from '../shared/connection';
import {
  cleanAddress, coveredBy, covers, deviceNamed, deviceUrl, isBareName, plainHost, RANGES, tailnetAddresses,
  type Tailnet, type TailscalePlan, type TailscaleStatus, type TailscaleWay, withoutPublicName,
} from '../shared/tailnet';
import type { TailscaleView } from '../shared/types';
import type { ConnectionHost } from './connection';
import { heldPage } from './lib/held';
import { IS_MAC } from './lib/shortcuts';
import { ALLOWANCES, allowances, REFUSALS, refusals, tailnetScript } from './lib/tailnetRules';
import { broadcast, caller, handle } from './hub';
import { incognito } from './incognito';

const SETTINGS_KEY = 'tailscale';
/** The network as it last was, and names found to lead into it: known before Tailscale answers. */
const KNOWN_KEY = 'tailnet';
/** This session's: tabs allowed one by one, those that `spoke`, and names without a dot that aren't a device's. */
const SESSION_KEY = 'tailscaleSession';
/** How often this computer's Tailscale is asked while nothing here uses it: a device may be new. */
const ASK_AGAIN = 5 * 60_000;
/** A native host that knows nothing of this never answers. */
const ANSWERS = 15_000;
const MAX_LEARNED = 100;
/** What the sidebar is told of, for the command bar. */
const MAX_DEVICES = 300;

export interface SpaceAccess {
  on: boolean;
  /** Added by hand: things on the local network. Kept to the Spaces that name them, whether `on` or not. */
  addresses: string[];
}
export interface TailscaleSettings {
  on: boolean;
  way: TailscaleWay;
  spaces: Record<string, SpaceAccess>;
}

/** What connection.ts knows and does. */
export interface TailscaleSide {
  /** The way normal windows go. */
  way(): RouteState & { tor: boolean; relayed: boolean; name: string };
  /** Whether requests are known to get to the relay, and why not if something is wrong. */
  relay(): { there: boolean; problem?: string };
  call: ConnectionHost['call'];
  /** Who may reach the network changed: tells Chromium. */
  rules(): Promise<void>;
  /** The native host too. */
  replan(): void;
}

export interface TailscaleContext {
  /** Flecha's open tabs, with the Space each is in: none for a favorite that every Space shows. */
  tabs(): Array<{ id: string; chromeId: number; spaceId?: string }>;
  spaces(): Array<{ id: string; name: string; emoji?: string }>;
  open(address: string): void;
  broadcastState(): void;
  /** A short message in the window a tab is in front of. */
  flash(chromeId: number, message: string): void;
}

/** What held.html says of an address that is kept. */
export interface TailscaleRefusal {
  why: 'ready' | 'elsewhere' | 'incognito' | 'tor' | 'starting' | 'signin' | 'down';
  message?: string;
  /** Added by hand, rather than the network's. */
  added?: boolean;
  /** Only a guess: Tailscale couldn't be asked whose name it is. */
  guess?: boolean;
  /** The Space it can be allowed in. */
  space?: string;
}

let settings: TailscaleSettings = { on: false, way: 'mac', spaces: {} };
let known: Tailnet | undefined;
/** Other names that led to an address that is kept. */
let learned: Array<{ host: string; address: string }> = [];
/** Whether macOS has a proxy set, as last known: a script would take its place. Not known on other systems. */
let proxied: boolean | undefined;
/** Tailscale's last word this session. */
let said: TailscaleStatus | undefined;
let others: string[] = [];
const marked = new Set<number>();
let side: TailscaleSide | undefined;
let ctx: TailscaleContext | undefined;
/** Chromium didn't take the rules. */
let broken = false;

function cleanSettings(raw: Partial<TailscaleSettings> | undefined): TailscaleSettings {
  const spaces: TailscaleSettings['spaces'] = {};
  for (const [id, access] of Object.entries(raw?.spaces ?? {})) {
    const addresses = [...new Set((Array.isArray(access?.addresses) ? access.addresses : []).map((address) => cleanAddress(String(address))).filter((address) => address !== undefined))];
    if (access?.on === true || addresses.length) spaces[id] = { on: access?.on === true, addresses };
  }
  return { on: raw?.on === true, way: raw?.way === 'own' ? 'own' : 'mac', spaces };
}

export const tailscaleOn = () => settings.on;
const accessOf = (id: string): SpaceAccess => settings.spaces[id] ?? { on: false, addresses: [] };

// ---- whose an address is -----------------------------------------------------------------------

const added = () => [...new Set(Object.values(settings.spaces).flatMap(({ addresses }) => addresses))];
/** Whether the network is known well enough to tell its names from others'. */
const sure = () => (settings.way === 'own' ? !!known : !!said && said.state !== 'failed');
const network = () => (sure() ? tailnetAddresses(known) : [...new Set([...tailnetAddresses(known), ...tailnetAddresses(undefined)])]);
const withLearned = (addresses: string[]) => [...addresses, ...learned.filter(({ address }) => coveredBy(addresses, address)).map(({ host }) => host)];

/** Which list an address is on: the network's, or those added by hand. */
function whose(url: string): { network: boolean; added: string[] } | undefined {
  if (!settings.on || !/^(https?|wss?):/i.test(url)) return undefined;
  let host: string;
  try {
    host = plainHost(new URL(url).hostname);
  } catch {
    return undefined;
  }
  // The name itself, or where it was seen to lead.
  const at = [host, ...learned.filter((name) => covers(name.host, host)).map(({ address }) => address)];
  const mine = added().filter((address) => at.some((one) => covers(address, one)));
  const theirs = at.some((one) => coveredBy(network(), one)) || (isBareName(host) && !others.includes(host));
  return theirs || mine.length ? { network: theirs, added: mine } : undefined;
}

/** Whether an address is kept to some Spaces and tabs. */
export const isKept = (url: string) => !!whose(url);

/** Whether a tab was allowed an address, whatever state the network is in. */
function permits(chromeId: number, kept: NonNullable<ReturnType<typeof whose>>) {
  if (marked.has(chromeId)) return true;
  const access = settings.spaces[ctx?.tabs().find((tab) => tab.chromeId === chromeId)?.spaceId ?? ''];
  return !!access?.on && (kept.network || kept.added.some((address) => access.addresses.includes(address)));
}

/** Whether an address opens in a tab now. */
export function opensIn(chromeId: number | undefined, url: string) {
  const kept = whose(url);
  return !kept || (chromeId !== undefined && !incognito && permits(chromeId, kept) && stateFor(kept).state === 'ready');
}

/** Where the page of a device opens although it has no https, if its address doesn't. */
export const plainAddress = (url: string) => withoutPublicName(known, url);

/** Where the network is known by its name alone, this computer's Tailscale is asked whose a name without a dot is. */
async function settleName(url: string) {
  const { hostname } = new URL(url);
  const host = plainHost(hostname);
  if (!isBareName(host) || others.includes(host) || coveredBy(added(), host)) return;
  if (settings.way === 'mac') await ask();
  if ((settings.way === 'mac' && !sure()) || deviceNamed(known, host)) return;
  others.push(host);
  void remember();
  await side?.rules();
}

// ---- how it is ------------------------------------------------------------------------------------

/** Whether what is kept goes to the relay, or nowhere, by a script: only where that takes no other proxy's place, which would send everything else out directly. */
const scripted = () => settings.on && proxied === false;

/** Why Flecha's own can't be reached while pages go this computer's own way: there is no script to lead to it. */
function noWay(): RouteState {
  if (proxied) return { state: 'down', message: 'macOS has a proxy set, which Flecha couldn’t keep to beside a Tailscale of its own. Use this Mac’s Tailscale instead' };
  if (IS_MAC) return { state: 'starting', message: 'Looking whether macOS has a proxy set' };
  return { state: 'down', message: 'Flecha can’t tell here whether this computer has a proxy set, which it would go around with a Tailscale of its own. Use this computer’s Tailscale instead' };
}

/** How the relay is, where what is kept goes through it. */
function relayState({ way, relay }: TailscaleSide): RouteState {
  const now = way();
  if (now.relayed && now.state !== 'ready') return { state: now.state, message: now.message };
  if (!now.relayed && !(scripted() && wanted())) return { state: 'ready' };
  const { there, problem } = relay();
  return problem ? { state: 'down', message: problem } : { state: there ? 'ready' : 'starting' };
}

/** How the network is, for the tabs that may reach it. */
function networkState(): RouteState & { signIn?: boolean; idle?: boolean } {
  // Which way pages go isn't known yet: it may be Tor.
  if (!side) return { state: 'starting' };
  if (broken) return { state: 'down', message: 'Chromium didn’t take the rules that keep the rest of Flecha out, so nothing opens' };
  if (side.way().tor) return { state: 'down', message: 'Normal windows go through Tor, which never uses Tailscale' };
  const own = settings.way === 'own';
  if (own && !wanted()) return { state: 'down', idle: true, message: 'It runs while a tab that may use it is open' };
  if (own && !side.way().relayed && !scripted()) return noWay();
  const relay = relayState(side);
  if (relay.state !== 'ready') return relay;
  if (own && !said) return { state: 'starting' };
  // This computer's couldn't be asked. What was allowed may open all the same; the rest stays shut.
  if (!said || (said.state === 'failed' && !own)) return { state: 'ready', message: said?.message };
  if (said.state === 'on') return { state: 'ready' };
  if (said.state === 'starting') return { state: 'starting', message: said.message };
  return { state: 'down', message: said.message, signIn: said.state === 'signin' && own };
}

/** What was added by hand is on this computer's own network, whatever Tailscale does. */
const addedState = (): RouteState => (broken || !side || side.way().tor ? networkState() : relayState(side));
function stateFor(kept: NonNullable<ReturnType<typeof whose>>) {
  const now = kept.network ? networkState() : addedState();
  // On both lists: either way there will do.
  return now.state !== 'ready' && kept.added.length ? addedState() : now;
}

const allowedTabs = () => {
  const open = ctx?.tabs() ?? [];
  return [...new Set([...marked, ...open.filter(({ spaceId }) => spaceId && settings.spaces[spaceId]?.on).map(({ chromeId }) => chromeId)])];
};
const wanted = () => settings.on && allowedTabs().length > 0;

/** For the native host; undefined while this is off. */
export const tailscalePlan = (): TailscalePlan | undefined => (settings.on && !incognito ? { way: settings.way, addresses: added(), wanted: wanted(), relay: scripted() && wanted() } : undefined);

/** Where Chromium sends pages while normal windows go direct: what is kept to the relay while a tab may reach it, or else nowhere, and nothing else. */
export const tailscaleProxy = (port: number | undefined) =>
  scripted() ? tailnetScript([...new Set([...network(), ...added(), ...(known?.devices.map(({ name }) => name) ?? [])])], wanted() ? port : undefined) : undefined;

let applied = ['', ''];
/**
 * Puts the rules in place: the refusals first, so that nothing is allowed that isn't refused
 * elsewhere. It never throws: Tor's and the proxies' rules don't wait on these.
 */
export async function tailscaleRules() {
  const refused = settings.on ? refusals([...new Set([...withLearned(network()), ...withLearned(added())])], others) : [];
  const { updateDynamicRules, updateSessionRules } = chrome.declarativeNetRequest;
  const refuse = JSON.stringify(refused);
  try {
    if (refuse !== applied[0]) await updateDynamicRules({ removeRuleIds: REFUSALS, addRules: refused });
    broken = false;
    applied[0] = refuse;
  } catch (err) {
    broken = true;
    applied[0] = '';
    // What every network is made of, at least; and nobody is allowed anything.
    await updateDynamicRules({ removeRuleIds: REFUSALS, addRules: refusals(tailnetAddresses(undefined), []) }).catch(() => undefined);
    console.error('Flecha shell: the rules for Tailscale couldn’t be set', err);
  }
  // Chromium stopped the background and started it again: until its tabs are known, what this session allowed goes on.
  if (settings.on && !side) return;
  const open = ctx?.tabs() ?? [];
  const on = Object.entries(settings.spaces).filter(([, access]) => access.on);
  const allowed = allowances(
    !settings.on
      ? []
      : [
          ...(networkState().state === 'ready' ? [{ addresses: withLearned(network()), bareNames: true, tabIds: allowedTabs() }] : []),
          ...(addedState().state === 'ready'
            ? [
                { addresses: withLearned(added()), tabIds: [...marked] },
                ...on.map(([id, { addresses }]) => ({ addresses: withLearned(addresses), tabIds: open.filter(({ spaceId }) => spaceId === id).map(({ chromeId }) => chromeId) })),
              ]
            : []),
        ],
  );
  const allow = JSON.stringify(allowed);
  if (allow === applied[1]) return;
  applied[1] = '';
  try {
    await updateSessionRules({ removeRuleIds: ALLOWANCES, addRules: allowed });
    applied[1] = allow;
  } catch (err) {
    broken = true;
    // What was allowed before may not be any more.
    await updateSessionRules({ removeRuleIds: ALLOWANCES }).catch(() => undefined);
    console.error('Flecha shell: the rules for Tailscale couldn’t be set', err);
  }
}

// ---- what Tailscale says --------------------------------------------------------------------------

/** Its last word, from the native host; undefined when that has gone. */
export function tailscaleSaid(next: TailscaleStatus | undefined) {
  if (!settings.on || JSON.stringify(next) === JSON.stringify(said)) return;
  // This computer's goes on without the native host; Flecha's own went with it.
  if (!next && settings.way === 'mac') return;
  said = next;
  if (next?.tailnet && JSON.stringify(next.tailnet) !== JSON.stringify(known)) {
    known = next.tailnet;
    others = others.filter((host) => !deviceNamed(known, host));
    void remember();
  }
  changed();
}

/** The native host looked whether macOS has a proxy set. */
export function tailscaleBeside(proxy: boolean | undefined) {
  if (!settings.on || proxy === undefined || proxy === proxied) return;
  proxied = proxy;
  void remember();
  changed();
}

let asking: Promise<void> | undefined;
/** Asks this computer's Tailscale how it is. */
function ask(): Promise<void> {
  if (!settings.on || settings.way !== 'mac' || !side) return Promise.resolve();
  asking ??= Promise.race([side.call('readTailscale'), new Promise<never>((_, late) => setTimeout(() => late(new Error('it doesn’t answer')), ANSWERS))])
    .catch((err): TailscaleStatus => {
      const why = err instanceof Error ? err.message : String(err);
      return { state: 'failed', message: /^No method/.test(why) ? 'Flecha’s helper is older than this version of Flecha, so Tailscale can’t be asked how it is' : `Tailscale can’t be asked how it is: ${why}` };
    })
    .then((answer) => {
      asking = undefined;
      // The way may have changed meanwhile, or the one that is running has said so itself.
      if (settings.way === 'mac') tailscaleSaid(answer);
    });
  return asking;
}

const remember = () =>
  Promise.all([chrome.storage.local.set({ [KNOWN_KEY]: { known, learned, proxied } }), chrome.storage.session.set({ [SESSION_KEY]: { tabs: [...marked], spoke: [...spoke], others } })]).catch((err) => console.error('Flecha shell: Tailscale’s network couldn’t be kept', err));

/** An answer came from an address that is kept, under a name that isn't: its name is, from now on. */
async function sawAnswer({ ip, url, fromCache }: { ip?: string; url: string; fromCache: boolean }) {
  if (!ip || fromCache) return;
  const host = plainHost(new URL(url).hostname);
  const had = learned.find((name) => name.host === host);
  const inside = coveredBy([...RANGES, ...(known?.subnets ?? []), ...added()], ip);
  if (inside ? had?.address === ip || coveredBy([ip, ...network(), ...added()], host) : !had) return;
  // Through a proxy, every answer comes from that proxy's address. Our script sends such names straight there.
  if (side?.way().relayed || proxied !== false) return;
  const { value, levelOfControl } = await chrome.proxy.settings.get({});
  if (value?.mode !== 'system' && !/by_this/.test(levelOfControl)) return;
  learned = [...learned.filter((name) => name.host !== host), ...(inside ? [{ host, address: ip }] : [])].slice(-MAX_LEARNED);
  void remember();
  await side?.rules();
  await evict();
}

// ---- tabs ------------------------------------------------------------------------------------------

/** Tabs whose page, one of another site, got something that is kept: a picture, a WebSocket, an answer that goes on and on. */
const spoke = new Set<number>();
function speaks(tabId: number, does = true) {
  if (tabId < 0 || spoke.has(tabId) === does) return;
  if (does) spoke.add(tabId);
  else spoke.delete(tabId);
  void remember();
}
/** Tabs that were told that something in their page was refused. */
const told = new Set<number>();

/** Takes the network's pages away from tabs that may not, or no longer, have them, with the connections they hold. */
async function evict() {
  for (const tab of await chrome.tabs.query({})) {
    const page = tab.pendingUrl || tab.url || '';
    if (tab.id === undefined || !/^https?:/i.test(page)) continue;
    const kept = whose(page);
    if (kept ? !permits(tab.id, kept) : spoke.has(tab.id) && !allowedTabs().includes(tab.id)) {
      speaks(tab.id, false);
      await (kept ? chrome.tabs.update(tab.id, { url: heldPage(page) }) : chrome.tabs.reload(tab.id)).catch(() => undefined);
    }
  }
}

let counted = '';
/** Tabs opened, closed or moved, or a Space changed: counts again who may. */
export function countTabs() {
  if (!settings.on || incognito || !ctx) return;
  const spaces = new Set(ctx.spaces().map(({ id }) => id));
  // A Space that was deleted: what was kept to it alone is nobody's any more.
  if (Object.keys(settings.spaces).some((id) => !spaces.has(id))) {
    settings.spaces = Object.fromEntries(Object.entries(settings.spaces).filter(([id]) => spaces.has(id)));
    void chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  }
  const now = JSON.stringify([allowedTabs(), settings.spaces, ctx.tabs().filter(({ spaceId }) => spaceId && settings.spaces[spaceId]?.on).map(({ chromeId, spaceId }) => [chromeId, spaceId])]);
  if (now === counted) return;
  counted = now;
  changed();
}

let planned = '';
/** Brings Chromium, the native host and the sidebar in line, then the tabs. */
function changed() {
  const plan = JSON.stringify([tailscalePlan(), tailscaleProxy(0)]);
  if (plan !== planned) {
    planned = plan;
    side?.replan();
  }
  void side
    ?.rules()
    .then(evict)
    .catch((err) => console.error('Flecha shell: Tailscale’s tabs couldn’t be brought in line', err));
  // Pages that wait ask again, and Settings.
  broadcast('connection:changed');
  ctx?.broadcastState();
}

const onSocket = ({ tabId, url }: { tabId: number; url: string }) => {
  if (isKept(url)) speaks(tabId);
  return undefined;
};
const onAnswer = (details: chrome.webRequest.OnResponseStartedDetails) => {
  onSocket(details);
  void sawAnswer(details).catch(() => undefined);
};
/** Pages whose https just failed by itself, by tab. */
const noHttps = new Map<number, string>();
export const httpsFailed = (chromeId: number, url: string) => noHttps.get(chromeId) === url.replace(/^http:/i, 'https:');
const onRefused = ({ error, url, tabId, type }: chrome.webRequest.OnErrorOccurredDetails) => {
  if (type === 'main_frame' && !/BLOCKED_BY_CLIENT/.test(error)) noHttps.set(tabId, url);
  if (type === 'main_frame' || tabId < 0 || told.has(tabId) || !/BLOCKED_BY_CLIENT/.test(error)) return;
  const kept = whose(url);
  if (!kept || permits(tabId, kept)) return;
  told.add(tabId);
  ctx?.flash(tabId, 'This page asked for something on your private network, and was refused');
};
const onPage = ({ tabId, frameId }: { tabId: number; frameId: number }) => {
  if (frameId !== 0) return;
  speaks(tabId, false);
  told.delete(tabId);
  noHttps.delete(tabId);
};

/** Listens to requests only while this is on. */
function listen() {
  const { onResponseStarted, onErrorOccurred, onBeforeRequest } = chrome.webRequest;
  const { onCommitted } = chrome.webNavigation;
  if (!settings.on || incognito) {
    onResponseStarted.removeListener(onAnswer);
    onErrorOccurred.removeListener(onRefused);
    onBeforeRequest.removeListener(onSocket);
    onCommitted.removeListener(onPage);
  } else if (!onCommitted.hasListener(onPage)) {
    onResponseStarted.addListener(onAnswer, { urls: ['http://*/*', 'https://*/*'] });
    onErrorOccurred.addListener(onRefused, { urls: ['<all_urls>'] });
    onBeforeRequest.addListener(onSocket, { urls: ['ws://*/*', 'wss://*/*'], types: ['websocket' as chrome.webRequest.ResourceType] });
    onCommitted.addListener(onPage);
  }
}

/**
 * A service worker asks in no tab's name, so the network's sites get none. One from before this
 * was on would go on standing between such a site and its pages, and fail them.
 */
async function forgetWorkers() {
  const visited = await chrome.history.search({ text: '', startTime: 0, maxResults: 20_000 });
  const origins = [...new Set(visited.map(({ url = '' }) => (isKept(url) ? new URL(url).origin : '')).filter(Boolean))].slice(0, 500);
  if (origins.length) await chrome.browsingData.remove({ origins: origins as [string, ...string[]] }, { serviceWorkers: true });
}

chrome.tabs.onRemoved.addListener((tabId) => {
  speaks(tabId, false);
  told.delete(tabId);
  noHttps.delete(tabId);
  if (!marked.delete(tabId)) return;
  void remember();
  countTabs();
});
chrome.tabs.onReplaced.addListener((now, before) => {
  if (!marked.delete(before)) return;
  marked.add(now);
  void remember();
  countTabs();
});

// ---- Settings, the menus and the page shown instead ---------------------------------------------------

async function save(next: Partial<TailscaleSettings>) {
  const before = settings;
  settings = cleanSettings({ ...settings, ...next });
  if (settings.way !== before.way || !settings.on) {
    // Another network, perhaps.
    if (settings.way !== before.way) known = undefined;
    said = undefined;
    others = [];
  }
  if (!settings.on) {
    marked.clear();
    proxied = undefined;
  }
  listen();
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  await remember();
  counted = '';
  countTabs();
  // Off, or without a window: nothing was counted.
  if (!counted) changed();
  if (!settings.on) return;
  await ask();
  if (!before.on) await forgetWorkers().catch((err) => console.error('Flecha shell: old service workers stay', err));
}

const saveSpace = (id: string, next: Partial<SpaceAccess>) => save({ spaces: { ...settings.spaces, [id]: { ...accessOf(id), ...next } } });

async function mark(chromeId: number, on: boolean) {
  if (on) marked.add(chromeId);
  else marked.delete(chromeId);
  await remember();
  countTabs();
}

/** What Flecha's own page says of an address that is kept; undefined for any other. */
export async function explainTailscale(url: string, chromeId: number | undefined): Promise<TailscaleRefusal | undefined> {
  if (isKept(url)) await settleName(url);
  const kept = whose(url);
  if (!kept) return undefined;
  if (incognito) return { why: 'incognito' };
  if (side?.way().tor) return { why: 'tor' };
  // A tab that was just opened is in its Space a moment later.
  const tab = () => ctx?.tabs().find((one) => one.chromeId === chromeId);
  for (let i = 0; i < 10 && !tab(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  const about = { added: !kept.network, guess: !sure() && kept.network && !coveredBy(network(), new URL(url).hostname) };
  if (chromeId === undefined || !permits(chromeId, kept)) return { why: 'elsewhere', ...about, space: ctx?.spaces().find(({ id }) => id === tab()?.spaceId)?.name };
  const { state, message, signIn } = stateFor(kept) as ReturnType<typeof networkState>;
  return { why: signIn ? 'signin' : state, message, ...about };
}

/** A page that was allowed didn't open: perhaps Tailscale was just turned off. */
export const askAgain = () => ask();

export function registerTailscale(context: TailscaleContext) {
  ctx = context;
  handle({
    'tailscale:get': async () => {
      const tools = await side?.call('findConnectionTools').catch(() => undefined);
      if (!said) await ask();
      const { way } = settings;
      return { on: settings.on, way, state: networkState(), spaces: ctx!.spaces().map((space) => ({ ...space, ...accessOf(space.id) })), devices: known?.devices.length ?? 0, signedIn: way === 'own' && !!known, tools };
    },
    'tailscale:set': ({ on, way }: Partial<TailscaleSettings>) => save({ ...(on === undefined ? {} : { on }), ...(way === undefined ? {} : { way }) }),
    /** Answers with what of it can't be an address. */
    'tailscale:addresses': async (id: string, typed: string) => {
      const words = String(typed).split(/[\s,;]+/).filter(Boolean);
      const wrong = words.filter((word) => !cleanAddress(word));
      if (!wrong.length) await saveSpace(String(id), { addresses: words });
      return wrong;
    },
    'tailscale:ask': () => ask(),
    'tailscale:signIn': async () => {
      const address = await side!.call('signInTailscale');
      if (address && /^https:\/\//.test(address)) ctx!.open(address);
    },
    'tailscale:signOut': async () => {
      await side!.call('signOutTailscale');
      known = undefined;
      said = undefined;
      await remember();
      changed();
    },
    setTailscaleInSpace: (id: string, on: boolean) => saveSpace(String(id), { on: !!on }),
    setTailscaleInTab: (id: string, on: boolean) => {
      const tab = ctx!.tabs().find((one) => one.id === id);
      return tab && mark(tab.chromeId, !!on);
    },
    /** From the page shown instead: here, for the address it stands for. */
    'tailscale:allow': async (where: 'space' | 'tab', url: string) => {
      const chromeId = caller()?.tabId;
      const kept = whose(String(url));
      if (chromeId === undefined || !kept || incognito) return;
      if (where === 'tab') return mark(chromeId, true);
      const id = ctx!.tabs().find((one) => one.chromeId === chromeId)?.spaceId;
      if (id) await saveSpace(id, { on: true, addresses: [...accessOf(id).addresses, ...(kept.network ? [] : kept.added)] });
    },
  });
  countTabs();
}

/** For the menus: whether a Space, or a tab by itself, is allowed; undefined while this is off. */
export const tailscaleIn = ({ spaceId, chromeId }: { spaceId?: string; chromeId?: number }) =>
  settings.on && !incognito ? { space: !!spaceId && !!settings.spaces[spaceId]?.on, tab: chromeId !== undefined && marked.has(chromeId) } : undefined;

/** For the sidebar: what is allowed, and the devices to offer where they open. */
export function tailscaleView(spaceId: string, chromeId: number | undefined): TailscaleView | undefined {
  const here = tailscaleIn({ spaceId, chromeId });
  if (!here) return undefined;
  const offered = (here.space || here.tab) && known && !side?.way().tor ? known.devices.slice(0, MAX_DEVICES) : [];
  return {
    space: here.space,
    tabs: (ctx?.tabs() ?? []).filter((tab) => marked.has(tab.chromeId)).map(({ id }) => id),
    devices: offered.map((device) => ({ name: device.name, url: deviceUrl(known!, device), online: device.online })),
  };
}

// ---- starting ---------------------------------------------------------------------------------------------

async function read() {
  const local = (await chrome.storage.local.get([SETTINGS_KEY, KNOWN_KEY])) as { [SETTINGS_KEY]?: Partial<TailscaleSettings>; [KNOWN_KEY]?: { known?: Tailnet; learned?: typeof learned; proxied?: boolean } };
  settings = cleanSettings(local[SETTINGS_KEY]);
  known = local[KNOWN_KEY]?.known;
  learned = local[KNOWN_KEY]?.learned ?? [];
  proxied = local[KNOWN_KEY]?.proxied;
}

/** Before any page opens. An incognito window's copy only follows, to say why nothing opens there. */
export async function beginTailscale() {
  await read();
  const session = ((await chrome.storage.session.get(SESSION_KEY)) as { [SESSION_KEY]?: { tabs: number[]; spoke: number[]; others: string[] } })[SESSION_KEY];
  others = session?.others ?? [];
  if (incognito) return chrome.storage.onChanged.addListener((changes, area) => void (area === 'local' && (changes[SETTINGS_KEY] || changes[KNOWN_KEY]) && read().then(evict)));
  const open = new Set((await chrome.tabs.query({})).map(({ id }) => id));
  for (const id of session?.tabs ?? []) if (open.has(id)) marked.add(id);
  for (const id of session?.spoke ?? []) if (open.has(id)) spoke.add(id);
  listen();
}

/** Once the native host module is there (the regular copy only). */
export function attachTailscale(connection: TailscaleSide) {
  side = connection;
  planned = '';
  counted = '';
  countTabs();
  void ask();
  setInterval(() => void (wanted() || ask()), ASK_AGAIN);
}

/** Whether Flecha may ask a host for something by itself, in no tab's name. */
export const mayAsk = (host: string) => !isKept(`http://${host}/`);
