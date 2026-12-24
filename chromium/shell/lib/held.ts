/**
 * The page Flecha shows in place of one its connection can't open now (held.html), which keeps
 * that page's address after the #; and the onion version a site says it has.
 */
import { isOnion } from '../../shared/connection';

const HELD = /^held\.html(?:\?(?:failed|https|onion|plain))?#/;
const root = () => (typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : '/');

/**
 * `why`, when it isn't waiting for the connection: 'failed', it was tried and didn't open; 'https', a site without it in a Tor window; 'onion', an
 * onion site without it in a normal one, which Chromium turns down; 'plain', one of the person's own network that it turns down the same way.
 */
export const heldPage = (address: string, why?: 'failed' | 'https' | 'onion' | 'plain') => `${root()}held.html${why ? `?${why}` : ''}#${encodeURIComponent(address)}`;

/** The address a held page stands for; undefined for any other page. */
export function heldAddress(page: string | undefined, base = root()): string | undefined {
  const rest = page?.startsWith(base) ? page.slice(base.length) : '';
  if (!HELD.test(rest)) return undefined;
  try {
    const address = decodeURIComponent(rest.replace(HELD, ''));
    return /^https?:\/\//i.test(address) ? address : undefined;
  } catch {
    return undefined;
  }
}

/** The onion version a page names in its Onion-Location header: only an https page may, and only an onion address will do. */
export function onionOffer(page: string, header: string | undefined): string | undefined {
  if (!header || !page.startsWith('https://') || isOnion(page)) return undefined;
  try {
    const { protocol, href } = new URL(header.trim());
    return /^https?:$/.test(protocol) && isOnion(href) ? href : undefined;
  } catch {
    return undefined;
  }
}
