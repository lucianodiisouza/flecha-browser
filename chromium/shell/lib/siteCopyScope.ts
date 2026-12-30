/**
 * Saving a site: which of its links the copy follows. Never to another site, never through a link
 * that looks like it does something, and not for ever: calendars and filters have no last page.
 */
import robotsParser from 'robots-parser';
import { DOCUMENTS, pageKey, type CopyLink, type CopyScope } from '../../shared/siteCopy';

/** The name a site can use in its robots.txt to say something about these copies. */
export const ROBOT = 'Flecha';
/** A site may ask for more seconds between pages than anyone would wait for. */
const MAX_CRAWL_DELAY = 60;

const site = (url: URL) => url.host.replace(/^www\./, '');

const parse = (address: string) => {
  try {
    return new URL(address);
  } catch {
    return undefined;
  }
};

/**
 * The same site: the same host, with or without `www.`. Other subdomains don't count, since they
 * are often someone else's (user.github.io), or a site of their own.
 */
export function sameSite(a: string, b: string): boolean {
  const [x, y] = [parse(a), parse(b)];
  return !!x && !!y && /^https?:$/.test(x.protocol) && site(x) === site(y);
}

/** The part of the site a page is in: its folder, or the page itself when that would be everything. */
export function sectionOf(address: string): string {
  const { pathname } = new URL(address);
  const folder = pathname.replace(/[^/]*$/, '');
  return folder === '/' && pathname !== '/' ? `${pathname.replace(/\.\w+$/, '')}/` : folder;
}

export function inScope(address: string, start: string, scope: CopyScope, depth: number): boolean {
  if (scope === 'page' || !sameSite(address, start)) return false;
  if (scope === 'links') return depth <= 1;
  if (scope === 'site') return true;
  const section = sectionOf(start);
  return `${new URL(address).pathname}/`.startsWith(section);
}

const ending = (address: string) => /\.(\w{1,6})$/.exec(parse(address)?.pathname ?? '')?.[1].toLowerCase();
const PAGES = /^(x?html?|php\d?|aspx?|jsp|cfm|cgi|shtml)$/;

/** A page to open, a document to download, or neither (a program, an archive, a feed). */
export function linkKind(address: string): 'page' | 'document' | undefined {
  const end = ending(address);
  if (end && DOCUMENTS.includes(end)) return 'document';
  // `/v1.2` and `/node.js` are pages: an ending counts only when it is known to be a file's.
  return end && !PAGES.test(end) && FILES.test(end) ? undefined : 'page';
}
const FILES = /^(zip|gz|tgz|bz2|xz|7z|rar|tar|dmg|pkg|exe|msi|apk|deb|rpm|iso|jar|bin|command|sh|bat|ps1|vsix|crx|torrent|ics|vcf|xml|rss|atom|json|jsonl|css|woff2?|ttf|mov|avi|mkv|m3u8|mpd|ts|wav|flac|svgz?)$/;

/** Signing out, in the languages a link is likely to say it in. */
const SIGN_OUT = /(^|[-_/.=])(log-?_?(out|off)|sign-?_?(out|off)|d[eé]connexion|se-deconnecter|abmelden|ausloggen|cerrar-?sesi[oó]n|desconectar|esci|terminar-?sess[aã]o|uitloggen)([-_/.=]|$)/i;
const VERBS = 'delete|remove|destroy|erase|purge|unsubscribe|checkout|purchase|buy|vote|upvote|downvote|unlike|unfollow|supprimer|effacer|desabonner|acheter|commander|loschen|loeschen|kaufen|eliminar|borrar|comprar|elimina|acquista';
/** A part of an address that is an action: `delete`, `delete-account`, `item-delete`. A title of four words (`how-to-delete-files`) isn't. */
const ACTION = new RegExp(`^(\\w+[-_]){0,2}(${VERBS})([-_]\\w+){0,2}$`, 'i');
/** Words that are also subjects (`/docs/publish`): actions only when the address names one thing by its number (`/orders/12/cancel`). */
const ACTION_ON_ONE = /^(cancel|approve|reject|revoke|publish|unpublish|reset|like|follow|subscribe|report|flag|block|annuler)$/i;
const NUMBER = /^(\d+|[0-9a-f-]{16,})$/i;
const CART = /add[-_]?to[-_]?(cart|basket|bag|wishlist)|(cart|basket|panier|warenkorb|carrito|carrello)\/(add|remove|ajouter|clear)|ajouter[-_]au[-_]panier/i;
/** Query keys that name something to do, or prove who is asking to do it. */
const ACTION_KEY = /^(action|do|op|cmd|task|_?method|logout|signout|delete|remove(_item)?|add|add[-_]to[-_](cart|wishlist)|vote|like|follow|unsubscribe|replytocom|_?wpnonce|csrf(_?token)?|authenticity_token|sesskey)$/i;
const HARMLESS = /^(view|show|display|read|list|index|search)$/i;
const WORDS = /^(log ?out|log ?off|sign ?out|sign ?off|(se )?d[eé]connecter|d[eé]connexion|abmelden|cerrar sesi[oó]n|esci|delete|remove|supprimer|l[oö]schen|eliminar|unsubscribe|se d[eé]sabonner|add to (cart|basket|bag|wishlist)|ajouter au panier|buy( now)?|acheter|vote)$/i;

/** Whether a link looks like it changes something: signs out, deletes, buys. Better one page fewer than that. */
export function actsOn({ url, text, acts }: CopyLink): boolean {
  if (acts || WORDS.test(text.trim())) return true;
  const address = parse(url);
  if (!address) return true;
  let path = address.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Judged as written.
  }
  if (SIGN_OUT.test(path) || SIGN_OUT.test(address.search) || CART.test(path)) return true;
  const parts = path.split('/').map((part) => part.replace(/\.\w+$/, '').normalize('NFD').replace(/\p{M}/gu, ''));
  if (parts.some((part) => ACTION.test(part) && part.split(/[-_]/).length <= 3)) return true;
  if (parts.some((part) => ACTION_ON_ONE.test(part)) && parts.some((part) => NUMBER.test(part))) return true;
  return [...address.searchParams].some(([key, value]) => ACTION_KEY.test(key) && !HARMLESS.test(value));
}

/** What robots.txt lets a copy open, and how long it asks to wait between two pages. */
export interface Robots {
  allows(address: string): boolean;
  /** Seconds. */
  delay: number;
}

/**
 * `status` 0 is no answer. As RFC 9309 has it: no file means everything is allowed, and a server
 * that can't say (an error, no answer) means nothing is.
 */
export function robotsOf(address: string, status: number, text: string): Robots {
  if (status >= 400 && status < 500) return { allows: () => true, delay: 0 };
  if (status < 200 || status >= 400) return { allows: () => false, delay: 0 };
  const robots = robotsParser(address, text);
  return {
    // Its rules are for one origin; http and https, www and not, are one site here.
    allows: (page) => robots.isAllowed(new URL(new URL(page).pathname + new URL(page).search, address).href, ROBOT) !== false,
    delay: Math.min(robots.getCrawlDelay(ROBOT) ?? 0, MAX_CRAWL_DELAY),
  };
}

/** Pages of one shape (`/calendar?month=#`) before they count as endless. */
const SAME_SHAPE = 25;

/** Notices addresses that a site makes up without end. */
export class Traps {
  private readonly shapes = new Map<string, number>();
  private readonly most: number;

  constructor(maxPages: number) {
    this.most = Math.max(SAME_SHAPE, Math.round(maxPages / 5));
  }

  /** Whether to leave this one; counts it if not. */
  catches(address: string): boolean {
    const url = new URL(address);
    const parts = url.pathname.split('/').filter(Boolean);
    if (address.length > 1000 || parts.length > 20) return true;
    // A relative link gone wrong: /a/b/a/b/a/b…
    if (parts.some((part, i) => parts.indexOf(part) === i && parts.filter((p) => p === part).length > 3)) return true;
    const shape = `${url.pathname.replace(/\d+/g, '#')}?${[...new Set(url.searchParams.keys())].sort().join('&')}`;
    // One page per address, with nothing counted up: a site's ordinary pages.
    if (shape === `${url.pathname}?`) return false;
    const seen = (this.shapes.get(shape) ?? 0) + 1;
    this.shapes.set(shape, seen);
    return seen > this.most;
  }
}

export interface Skipped {
  limit: number;
  robots: number;
  acts: number;
  trap: number;
}

/** The pages still to open, in the order they were found, nearest to the start first. */
export class Frontier {
  readonly skipped: Skipped = { limit: 0, robots: 0, acts: 0, trap: 0 };
  private readonly queue: Array<{ url: string; depth: number }> = [];
  private readonly seen = new Set<string>();
  private readonly documents = new Set<string>();
  private readonly traps: Traps;
  private given = 0;

  constructor(
    private readonly start: string,
    private readonly scope: CopyScope,
    private readonly maxPages: number,
    private readonly robots: Robots,
  ) {
    this.traps = new Traps(maxPages);
    this.queue.push({ url: start, depth: 0 });
    this.seen.add(pageKey(start));
  }

  /** An address that led to a page already saved isn't opened again. */
  saw(address: string) {
    this.seen.add(pageKey(address));
  }

  /** Takes a page's links in; answers with the documents among them that the copy should have. */
  add(links: CopyLink[], depth: number): string[] {
    const documents: string[] = [];
    for (const link of links) {
      const url = link.url.replace(/#.*/s, '');
      const key = pageKey(url);
      if (this.seen.has(key) || this.documents.has(url)) continue;
      const kind = linkKind(url);
      if (!kind || !sameSite(url, this.start)) continue;
      // A page on its own keeps the documents it links to, and none of the pages.
      if (kind === 'page' && !inScope(url, this.start, this.scope, depth + 1)) continue;
      const skip = actsOn(link) ? 'acts' : !this.robots.allows(url) ? 'robots' : kind === 'page' && this.traps.catches(url) ? 'trap' : undefined;
      if (kind === 'document') {
        this.documents.add(url);
        if (!skip) documents.push(url);
      } else {
        this.seen.add(key);
        if (!skip) this.queue.push({ url, depth: depth + 1 });
      }
      if (skip) this.skipped[skip]++;
    }
    return documents;
  }

  next() {
    if (this.given >= this.maxPages) return undefined;
    const page = this.queue.shift();
    if (page) this.given++;
    return page;
  }

  /** A page that turned out not to be one gives its place back. */
  giveBack() {
    this.given--;
  }

  get waiting() {
    return this.queue.length;
  }

  /** Pages found so far that the copy will hold, for the progress. */
  get expected() {
    return Math.min(this.maxPages, this.given + this.queue.length);
  }
}
