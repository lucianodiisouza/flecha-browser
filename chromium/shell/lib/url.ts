import type { SearchEngineId } from '../../shared/types';
import { endsInIdnDomain } from '../../shared/unicode.ts';

export const SEARCH_ENGINES: Record<SearchEngineId, { name: string; url: string }> = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  kagi: { name: 'Kagi', url: 'https://kagi.com/search?q=%s' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
};

export function searchEngine(id: SearchEngineId | undefined) {
  return SEARCH_ENGINES[id ?? 'google'] ?? SEARCH_ENGINES.google;
}

/** Turns whatever was typed in the command bar into a URL to load. */
export function resolveInput(raw: string, engine?: SearchEngineId): string {
  const input = raw.trim();
  if (!input) return 'about:blank';
  return webAddress(input) ?? searchEngine(engine).url.replace('%s', encodeURIComponent(input));
}

/** What was typed as a URL, completed (`github.com` → `https://github.com`); undefined when it reads as a search. */
export function webAddress(raw: string): string | undefined {
  const input = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || /^(about|data|file|mailto):/i.test(input)) return input;
  // Dev servers and devices on the network speak plain http, so these don't get https.
  if (/^(localhost|[a-z0-9.-]+\.localhost|(\d{1,3}\.){3}\d{1,3}|\[::1\])(:\d+)?([/?#].*)?$/i.test(input)) return `http://${input}`;
  // Onion sites mostly have no https, and Tor already encrypts all the way there.
  if (/^([a-z0-9-]+\.)+onion\.?(:\d+)?([/?#].*)?$/i.test(input)) return `http://${input}`;
  if (!/\s/.test(input) && (/^[^/?#]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(input) || endsInIdnDomain(input))) return `https://${input}`;
  return undefined;
}

/**
 * The browser's own pages (Settings, an extension's page, DevTools). They keep nothing in a
 * Space's cookies and storage, so they open in the profile's own partition whatever the Space.
 */
export function isBrowserPage(address: string): boolean {
  return /^(chrome|chrome-untrusted|chrome-extension|devtools):/i.test(address);
}
