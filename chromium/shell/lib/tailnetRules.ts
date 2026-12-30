/**
 * Tailscale in some Spaces and tabs only (tailscale.ts), as declarativeNetRequest rules and a
 * proxy script. Rules only, so they are tested without a browser.
 *
 * What is kept is refused to every request, and allowed again to the tabs that may: a tab
 * nobody knows yet, a request of no tab, an incognito window or a Flecha that is still starting
 * gets nothing. The refusals are dynamic rules, which Chromium keeps between sessions; those that
 * allow are session rules, the only kind that can be about a tab, and end with it.
 */
import { BARE_NAMES, hostPattern, INSIDE_IPV6, urlPattern } from '../../shared/tailnet';
import { NOWHERE, RELAY_HOST } from '../../shared/connection';

type Rule = chrome.declarativeNetRequest.Rule;
type Condition = chrome.declarativeNetRequest.RuleCondition;

const numbers = (first: number) => Array.from({ length: 400 }, (_, i) => first + i);
/** Numbers of ours: refusals (dynamic rules) and allowances (session rules). */
export const REFUSALS = numbers(9200);
export const ALLOWANCES = numbers(9600);
/** Under connection.ts's rules (100), which hold everything back at times; over the ad blocker's and privacy's. */
const REFUSE = 90;
const ALLOW = 91;
const NEVER = 92;

const EVERY = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'] as chrome.declarativeNetRequest.ResourceType[];

const isRange = (address: string) => address.includes(':') || /^[\d.]+(\/\d+)?$/.test(address);

/** Conditions that together match a list of addresses. */
function conditions(addresses: string[]): Condition[] {
  // Names are looked up by Chromium in a table, however many; a pattern is tried against each request.
  const names = addresses.filter((address) => !isRange(address) && address.includes('.'));
  const patterns = [...new Set(addresses.filter((address) => !names.includes(address)))];
  return [...(names.length ? [{ requestDomains: [...new Set(names)] }] : []), ...patterns.map((address) => ({ regexFilter: urlPattern(address) }))];
}

const numbered = (ids: number[], rules: Array<Omit<Rule, 'id'>>): Rule[] => rules.map((rule, i) => ({ id: ids[i], ...rule }));
const rule = (type: 'block' | 'allow', priority: number, condition: Condition): Omit<Rule, 'id'> => ({ priority, action: { type: type as chrome.declarativeNetRequest.RuleActionType }, condition: { ...condition, resourceTypes: EVERY } });

/** Refuses these addresses, and names without a dot but for `others`, which are known to be no device's. */
export const refusals = (addresses: string[], others: string[]): Rule[] =>
  numbered(REFUSALS, [
    rule('block', NEVER, { regexFilter: INSIDE_IPV6 }),
    rule('block', REFUSE, { regexFilter: BARE_NAMES, excludedRequestDomains: ['localhost', ...others] }),
    ...conditions(addresses).map((condition) => rule('block', REFUSE, condition)),
  ]);

export interface Allowed {
  addresses: string[];
  tabIds: number[];
  /** Names without a dot too: a device's, or one that nothing else answers to. */
  bareNames?: boolean;
}

/** Allows some tabs some of it. */
export const allowances = (allowed: Allowed[]): Rule[] =>
  numbered(
    ALLOWANCES,
    allowed
      .filter(({ tabIds }) => tabIds.length)
      .flatMap(({ addresses, tabIds, bareNames }) => [...(bareNames ? [{ regexFilter: BARE_NAMES }] : []), ...conditions(addresses)].map((condition) => rule('allow', ALLOW, { ...condition, tabIds }))),
  );

/**
 * Sends the network's hosts to the relay on a port, and nothing else; everything else goes as it
 * would without a script. Without a port they fail: with `mandatory`, a script that throws fails the page.
 * Onion names go nowhere, as they do without this script (ONION_NOWHERE), whose place it takes.
 */
export function tailnetScript(hosts: string[], port: number | undefined) {
  const pattern = `^\\[?(${[RELAY_HOST, ...hosts].map(hostPattern).join('|')})\\]?\\.?$`;
  const there = port ? `return 'PROXY 127.0.0.1:${port}'` : "throw new Error('Tailscale is not there yet')";
  return {
    mode: 'pac_script' as const,
    pacScript: { mandatory: true as const, data: `var kept = new RegExp(${JSON.stringify(pattern)}, 'i');\nfunction FindProxyForURL(url, host) {\n  if (/\\.onion\\.?$/i.test(host)) return 'PROXY 127.0.0.1:${NOWHERE}';\n  if (kept.test(host)) ${there};\n  return 'DIRECT';\n}` },
  };
}
