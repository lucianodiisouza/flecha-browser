/**
 * Privacy for every day (Settings › Privacy) as declarativeNetRequest rules: what leaves with a
 * request, and what a request asks for. Rules only, so they are tested without a browser;
 * features/privacy.ts puts them in place.
 */
import type { PrivacySettings } from '../../shared/types';

type Rule = chrome.declarativeNetRequest.Rule;
type Condition = chrome.declarativeNetRequest.RuleCondition;

/** Session rules' numbers, after connection.ts's. */
export const PRIVACY_RULES = Array.from({ length: 10 }, (_, i) => 9100 + i);

const EVERY = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'] as chrome.declarativeNetRequest.ResourceType[];
const PAGES = ['main_frame'] as chrome.declarativeNetRequest.ResourceType[];

/**
 * HTTPS Only is for Tor windows, always (features/privacy.ts): in normal ones Chromium asks by
 * itself before it opens a public site that has none.
 */
export type RuleSettings = PrivacySettings & { httpsOnly?: boolean };

/** Servers that seldom have https: this network's, by the end of their name… */
const PLAIN_ENDS = ['localhost', 'local', 'internal', 'test', 'lan', 'home', 'home.arpa', 'onion'];
/** …by address, and by a name without a dot. */
const PLAIN_PATTERNS = ['^http://[0-9.]+(:[0-9]+)?(/|$)', '^http://\\[', '^http://[^./:]+(:[0-9]+)?(/|$)'];

export function privacyRules(settings: RuleSettings | undefined, plainHosts: string[] = []): Rule[] {
  const rules: Rule[] = [];
  const add = (priority: number, action: Rule['action'], condition: Condition) => void rules.push({ id: PRIVACY_RULES[rules.length], priority, action, condition });
  const header = (name: string, value?: string) =>
    ({ type: 'modifyHeaders', requestHeaders: [value === undefined ? { header: name, operation: 'remove' } : { header: name, operation: 'set', value }] }) as Rule['action'];

  // Above the exceptions below: an "allow" also stops headers from being changed by lesser rules.
  if (settings?.gpc) add(60, header('sec-gpc', '1'), { resourceTypes: EVERY });
  if (settings?.trimReferrer) add(60, header('referer'), { domainType: 'thirdParty' as chrome.declarativeNetRequest.DomainType, resourceTypes: EVERY });

  if (settings?.httpsOnly) {
    add(50, { type: 'upgradeScheme' as chrome.declarativeNetRequest.RuleActionType }, { urlFilter: '|http://', excludedRequestDomains: [...PLAIN_ENDS, ...plainHosts], resourceTypes: PAGES });
    for (const regexFilter of PLAIN_PATTERNS) add(51, { type: 'allow' as chrome.declarativeNetRequest.RuleActionType }, { regexFilter, resourceTypes: PAGES });
  }
  return rules;
}

/** Whether HTTPS Only keeps this address from opening as it is. */
export const needsHttps = (address: string, settings: RuleSettings | undefined, plainHosts: string[]) => {
  if (!settings?.httpsOnly || !/^http:/i.test(address) || PLAIN_PATTERNS.some((pattern) => new RegExp(pattern, 'i').test(address))) return false;
  const { hostname } = new URL(address);
  return ![...PLAIN_ENDS, ...plainHosts].some((host) => hostname === host || hostname.endsWith(`.${host}`));
};
