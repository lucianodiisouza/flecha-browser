/**
 * Dangerous sites: what the lists say (features/unsafeSites.ts downloads them), which address is
 * on them, and the rules that keep Chromium from opening it. Everything is looked up on this
 * computer: no address leaves it.
 *
 * The lists are those of malware-filter (https://gitlab.com/malware-filter), put together twice a
 * day from OpenPhish, PhishTank, IPThreat and URLhaus, less the sites everybody uses.
 */
export type Danger = 'phishing' | 'malware';

export interface UnsafeList {
  /** Hosts dangerous as a whole, their subdomains included. */
  hosts: Set<string>;
  /** Single pages of hosts anybody can put a page on, by host: "/path?query" as the list has it. */
  pages: Map<string, string[]>;
}

export type UnsafeLists = Partial<Record<Danger, UnsafeList>>;

/** Chromium's and everyone's page to try a warning on; it is harmless. */
const SAMPLE_HOST = 'testsafebrowsing.appspot.com';
const SAMPLES: Array<[string, Danger]> = [
  ['/s/phishing.html', 'phishing'],
  ['/s/malware.html', 'malware'],
];

/** Reads a list, in the format of the lists for ad blockers: a host, or `||host/path^$all`, on each line. */
export function parseUnsafeList(text: string): UnsafeList {
  const list: UnsafeList = { hosts: new Set(), pages: new Map() };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line[0] === '!' || line[0] === '#') continue;
    const entry = line
      .replace(/^\|\|/, '')
      .replace(/\$(all|document|doc|popup)(,.*)?$/, '')
      .replace(/\^$/, '')
      .replace(/&amp;/g, '&');
    const at = entry.search(/[/?]/);
    const host = (at < 0 ? entry : entry.slice(0, at)).toLowerCase().replace(/:\d+$/, '');
    // A name with a dot, or an address: "com" alone would take half the web with it.
    if (!/^(?!-)[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(host)) continue;
    const path = at < 0 ? '' : entry.slice(at);
    if (path.replace(/[/?*]/g, '') === '') list.hosts.add(host);
    else {
      const pages = list.pages.get(host);
      if (pages) pages.push(path);
      else list.pages.set(host, [path]);
    }
  }
  return list;
}

/** Whether a new list can take the place of the last one: a broken or cut download can't. */
export const plausible = (list: UnsafeList, last?: UnsafeList) => list.hosts.size >= 1000 && (!last || list.hosts.size > last.hosts.size / 3);

/** The host and the domains above it: "a.b.co" is "a.b.co", then "b.co". */
export function* domainsOf(host: string) {
  for (let name = host; name.includes('.'); name = name.slice(name.indexOf('.') + 1)) yield name;
}

/** Starts with the entry, and goes on as a new part of the address: "/a" is "/a?b" and "/a/b", not "/ab". */
const under = (path: string, entry: string) => path.startsWith(entry) && (path.length === entry.length || /[/?=&]$/.test(entry) || /[^\w%.-]/.test(path[entry.length]));

/** What an address is listed for, or undefined. `allowed`: hosts the person opened all the same. */
export function dangerOf(address: string, lists: UnsafeLists, allowed: ReadonlySet<string> = new Set()): Danger | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const host = url.hostname.replace(/\.$/, '');
  if (allowed.has(host)) return undefined;
  const path = url.pathname + url.search;
  if (host === SAMPLE_HOST) return SAMPLES.find(([page]) => page === url.pathname)?.[1];
  for (const danger of ['phishing', 'malware'] as const) {
    const list = lists[danger];
    if (!list) continue;
    for (const name of domainsOf(host)) if (list.hosts.has(name)) return danger;
    if (list.pages.get(host)?.some((page) => under(path, page))) return danger;
  }
  return undefined;
}

type Rule = chrome.declarativeNetRequest.Rule;
const EVERYTHING = ['main_frame', 'sub_frame', 'script', 'stylesheet', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'] as chrome.declarativeNetRequest.ResourceType[];
/** Rule numbers of these rules' own. */
export const UNSAFE_RULES = { first: 70_000, most: 900, allow: 70_900 };
const HOSTS_PER_RULE = 2000;

/** The rules for the hosts: Chromium asks nothing of them, not even for a page that sends you there. */
export function unsafeRules(lists: UnsafeLists): Rule[] {
  const hosts = [...new Set(Object.values(lists).flatMap((list) => [...list.hosts]))];
  const rules: Rule[] = [];
  for (let i = 0; i < hosts.length && rules.length < UNSAFE_RULES.most; i += HOSTS_PER_RULE) {
    rules.push({
      id: UNSAFE_RULES.first + rules.length,
      priority: 100,
      action: { type: 'block' as chrome.declarativeNetRequest.RuleActionType },
      condition: { requestDomains: hosts.slice(i, i + HOSTS_PER_RULE), resourceTypes: EVERYTHING },
    });
  }
  return rules;
}

/** Lets the hosts opened all the same through. */
export function allowRule(allowed: ReadonlySet<string>): Rule[] {
  if (!allowed.size) return [];
  return [{ id: UNSAFE_RULES.allow, priority: 101, action: { type: 'allow' as chrome.declarativeNetRequest.RuleActionType }, condition: { requestDomains: [...allowed], resourceTypes: EVERYTHING } }];
}
