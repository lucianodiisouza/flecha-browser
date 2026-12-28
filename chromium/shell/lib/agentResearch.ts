/**
 * Research by coding agents: reading many pages at once and searching, in tabs that stay in the
 * background (agentResearch.ts). It goes easy on sites: a few pages at a time, two of the same
 * site, a pause between them. One that says "too many requests" or asks for a check that a
 * person is there is left alone, and the agent is told so; there is no way around it here.
 */
export const AT_ONCE = 6;
export const PER_SITE = 2;
/** Between two pages of the same site, in milliseconds. */
export const SITE_PAUSE = 700;

/**
 * What `work` answers, unless it takes past `until`: a page that hangs never answers at all.
 * It can't be stopped, so `late` gets what it still comes up with.
 */
export function within<T>(work: Promise<T>, until: number, late?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      reject(new Error('it took too long to load'));
    }, Math.max(0, until - Date.now()));
    work.then(
      (value) => (clearTimeout(timer), over ? late?.(value) : resolve(value)),
      (err) => (clearTimeout(timer), reject(err)),
    );
  });
}

export const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** The addresses worth opening, each once, in the order they came. */
export function webPages(urls: unknown[]): string[] {
  const pages = new Set<string>();
  for (const url of urls) {
    try {
      const { protocol, href } = new URL(String(url).trim());
      if (protocol === 'https:' || protocol === 'http:') pages.add(href);
    } catch {
      // Not an address: the agent finds it among those not read.
    }
  }
  return [...pages];
}

export interface Turns {
  atOnce?: number;
  perSite?: number;
  pause?: number;
  /** No page starts once this is true. */
  over?(): boolean;
  wait?(ms: number): Promise<unknown>;
  now?(): number;
}

/** Runs `read` for every page, several at a time but few of the same site. Resolves once all it started have ended. */
export async function inTurn(pages: string[], read: (url: string) => Promise<void>, options: Turns = {}): Promise<void> {
  const { atOnce = AT_ONCE, perSite = PER_SITE, pause = SITE_PAUSE, over = () => false, wait = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = options;
  const left = [...pages];
  const sites = new Map<string, { running: number; next: number }>();
  const running = new Set<Promise<void>>();
  while (left.length && !over()) {
    const at = running.size < atOnce ? left.findIndex((url) => { const s = sites.get(siteOf(url)); return !s || (s.running < perSite && s.next <= now()); }) : -1;
    if (at < 0) {
      // Something ends, or a site's pause does.
      await Promise.race([...running, wait(pause / 4)]);
      continue;
    }
    const [url] = left.splice(at, 1);
    const site = sites.get(siteOf(url)) ?? { running: 0, next: 0 };
    sites.set(siteOf(url), site);
    site.running++;
    site.next = now() + pause;
    const one: Promise<void> = read(url).catch(() => undefined).then(() => (site.running--, void running.delete(one)));
    running.add(one);
  }
  await Promise.all(running);
}

/** What READ_PAGE says of a page. */
export interface PageRead {
  title: string;
  url: string;
  /** The HTTP status, 0 when it isn't known. */
  status: number;
  text: string;
  /** It holds a CAPTCHA or another check that a person is there. */
  check: boolean;
  /** The state of its document: "loading", "interactive" or "complete". */
  ready?: string;
}

export type Verdict = 'read' | 'busy' | 'check' | 'refused' | 'empty';

export function verdict(page: PageRead): Verdict {
  if (page.status === 429) return 'busy';
  // Many forms carry a CAPTCHA of their own: it only stands in the way of a page with little else.
  if (page.check && (page.status === 403 || page.status === 503 || page.text.length < 1500)) return 'check';
  if (page.status >= 400) return 'refused';
  return page.text ? 'read' : 'empty';
}

export const WHY: Record<Exclude<Verdict, 'read'>, string> = {
  busy: 'the site says there were too many requests: leave it alone for a while',
  check: 'the site asks for a check that a person is there: its tab is open in Flecha, ask the person to answer it, then read it again',
  refused: 'the site answered with an error',
  empty: 'nothing to read on it',
};

/** Runs in the page: its address, status and text, the article's alone where there is one. */
export const READ_PAGE = `(() => {
  const all = (document.body?.innerText ?? '').trim();
  const main = [...document.querySelectorAll('article, main, [role="main"]')].map((e) => e.innerText.trim()).sort((a, b) => b.length - a.length)[0] ?? '';
  const checks = 'iframe[src*="challenges.cloudflare.com"], iframe[src*="recaptcha/"], iframe[src*="hcaptcha.com"], iframe[src*="captcha-delivery.com"], #challenge-form, #challenge-running, #captcha-form, .g-recaptcha, .h-captcha';
  return {
    title: document.title,
    url: location.href,
    status: performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0,
    text: main.length > 400 && main.length > all.length * 0.3 ? main : all,
    check: !!document.querySelector(checks),
    ready: document.readyState,
  };
})()`;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Runs in a page of search results, of any engine: the headings that are links, with the text around each. */
export const READ_RESULTS = `(() => {
  const results = [];
  for (const heading of document.querySelectorAll('h2, h3, [role="heading"], .title, a[data-testid="result-title-a"]')) {
    if (heading.closest('#tads, #tadsb, #bottomads, [data-text-ad], [data-testid="ad"], .b_ad, .ad-result')) continue;
    const link = heading.closest('a[href]') ?? heading.querySelector('a[href]');
    const title = heading.innerText?.trim();
    if (!link || !title) continue;
    let box = heading;
    while (box.parentElement && box.parentElement !== document.body && box.innerText.length < title.length + 90) box = box.parentElement;
    results.push({ title, url: link.href, snippet: box.innerText.length < 3000 ? box.innerText : '' });
    if (results.length >= 60) break;
  }
  return results;
})()`;

/** Where a result leads, out of the engine's own redirect. */
export function resultUrl(href: string): string | undefined {
  try {
    const url = new URL(href);
    const { hostname, pathname, searchParams } = url;
    let to: string | null | undefined;
    if (/(^|\.)google\.[a-z.]+$/.test(hostname) && pathname === '/url') to = searchParams.get('q') ?? searchParams.get('url');
    else if (/(^|\.)duckduckgo\.com$/.test(hostname) && pathname === '/l/') to = searchParams.get('uddg');
    else if (/(^|\.)bing\.com$/.test(hostname) && pathname === '/ck/a') to = atob((searchParams.get('u') ?? '').replace(/^a1/, '').replace(/-/g, '+').replace(/_/g, '/'));
    else return /^https?:$/.test(url.protocol) ? url.href : undefined;
    return to && /^https?:\/\//.test(to) ? new URL(to).href : undefined;
  } catch {
    return undefined;
  }
}

const words = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The results that lead away from the engine, each address once. */
export function searchResults(found: SearchResult[], engine: string, limit: number): SearchResult[] {
  const own = siteOf(engine).split('.').slice(-2).join('.');
  const results = new Map<string, SearchResult>();
  for (const { title, url, snippet } of found) {
    const to = resultUrl(url);
    if (!to || siteOf(to) === own || siteOf(to).endsWith(`.${own}`) || results.has(to)) continue;
    const name = words(title).slice(0, 200);
    // The text around a result starts with its title and address, which are there already.
    const about = words(snippet).split(name).pop()!.replace(/^[\s›.·…-]*(https?:\/\/)?\S+\.\S+( › \S+)*\s*/, '').trim();
    results.set(to, { title: name, url: to, snippet: about.slice(0, 300) });
    if (results.size >= limit) break;
  }
  return [...results.values()];
}

/** A search service with an address for programs, made for many searches, unlike an engine's own pages. */
export type AgentSearch = { service: 'brave'; key: string } | { service: 'searxng'; url: string };

export const BRAVE_API = 'https://api.search.brave.com/res/v1/web/search';

export function searchRequest(search: AgentSearch, query: string, limit: number): { url: string; headers: Record<string, string> } {
  const q = encodeURIComponent(query);
  if (search.service === 'brave') return { url: `${BRAVE_API}?q=${q}&count=${Math.min(limit, 20)}`, headers: { accept: 'application/json', 'x-subscription-token': search.key } };
  return { url: `${search.url.replace(/\/+$/, '').replace(/\/search$/, '')}/search?q=${q}&format=json`, headers: { accept: 'application/json' } };
}

/** The results in either service's answer. */
export function searchAnswer(answer: unknown, limit: number): SearchResult[] {
  const { web, results } = (answer ?? {}) as { web?: { results?: unknown }; results?: unknown };
  const list = Array.isArray(web?.results) ? web.results : Array.isArray(results) ? results : [];
  return (list as Array<Record<string, unknown>>)
    .filter((r) => typeof r?.url === 'string' && /^https?:/.test(r.url))
    .slice(0, limit)
    .map((r) => ({
      title: words(String(r.title ?? '')).slice(0, 200),
      url: String(r.url),
      // Brave marks the words it found with tags.
      snippet: words(String(r.description ?? r.content ?? '').replace(/<\/?[a-z]+>/gi, '')).slice(0, 300),
    }));
}

/** What Settings accept for a search service; undefined for none or something else. */
export function agentSearch(service: unknown, value: unknown): AgentSearch | undefined {
  const text = String(value ?? '').trim();
  if (service === 'brave' && /^[\w-]{10,200}$/.test(text)) return { service, key: text };
  if (service === 'searxng') {
    try {
      const { protocol, origin, pathname } = new URL(text.includes('://') ? text : `https://${text}`);
      if (text && /^https?:$/.test(protocol)) return { service, url: `${origin}${pathname.replace(/\/+$/, '')}` };
    } catch {
      return undefined;
    }
  }
  return undefined;
}
