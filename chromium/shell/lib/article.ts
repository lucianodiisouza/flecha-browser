/**
 * Reader Mode's extraction, without a browser: finds the article in a copy of the page and
 * rebuilds it from a whitelist of elements and attributes. The reader (features/reader.ts)
 * makes the copy and draws the result with createElement, so nothing from the page is ever
 * parsed as HTML and no script, handler or odd link can come along.
 */

/** An element of the page, copied: its tag in lower case, the attributes that matter, its children. */
export interface PageNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<PageNode | string>;
  /** Not on screen (display: none and the like). */
  hidden?: boolean;
}

/** What the page says about itself, outside its text. */
export interface PageInfo {
  url: string;
  title: string;
  ogTitle?: string;
  author?: string;
  siteName?: string;
}

/** An element of the article: only tags from KEPT, only attributes from `attributesFor`. */
export interface ArticleNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<ArticleNode | string>;
}

export interface Article {
  title: string;
  author?: string;
  site: string;
  minutes: number;
  content: Array<ArticleNode | string>;
}

// ---- reading the copy ---------------------------------------------------------

const isNode = <T>(child: T | string): child is T => typeof child !== 'string';

export function textOf(node: { children: Array<any> } | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

function* walk<T extends { children: Array<T | string> }>(node: T): Generator<T> {
  yield node;
  for (const child of node.children) if (isNode(child)) yield* walk(child);
}

/** How much of a block's text is links: menus and lists of teasers are nearly all links. */
function linkDensity(node: ArticleNode) {
  const all = squash(textOf(node)).length;
  if (!all) return 0;
  let linked = 0;
  for (const el of walk(node)) if (el.tag === 'a') linked += squash(textOf(el)).length;
  return Math.min(1, linked / all);
}

// ---- dropping what isn't the article --------------------------------------------

const DROPPED = new Set(
  'script style noscript template link meta nav aside footer form button input select textarea label dialog iframe object embed video audio canvas svg menu'.split(' '),
);
const DROPPED_ROLES = new Set('navigation complementary banner contentinfo search dialog alertdialog menu menubar toolbar tablist'.split(' '));
/** Words in a class or id that name what surrounds an article. Whole words, so "shared-layout" stays. */
const AROUND =
  /(^|[\s_-])(comments?|disqus|respond|share|sharing|social|related|recommend(ed|ations?)|read-?more|more-stories|newsletter|subscribe|subscription|promo|sponsor(ed)?|advert(isement)?s?|ads?|sidebar|breadcrumbs?|cookies?|consent|popup|modal|toolbar|pagination|pager|outbrain|taboola|toc|navbox|mw-editsection|noprint|skip-?link|sr-only|visually-hidden|headerlink)($|[\s_-])/i;

const isMain = (node: PageNode) => node.tag === 'article' || node.tag === 'main' || node.attrs.role === 'main' || node.attrs.role === 'article' || node.attrs.itemprop === 'articleBody';

function isAround(node: PageNode, pageText: number) {
  if (DROPPED.has(node.tag) || DROPPED_ROLES.has(node.attrs.role ?? '')) return true;
  if (node.tag === 'html' || node.tag === 'body' || !AROUND.test(`${node.attrs.class ?? ''} ${node.attrs.id ?? ''}`)) return false;
  // "has-sidebar" on the block that holds the whole article: a name isn't enough to drop that much.
  return !isMain(node) && textOf(node).length < pageText * 0.4;
}

/** The page without its menus, share bars, comments and hidden parts. A site header goes, an article's stays. */
function prune(node: PageNode, pageText: number, inMain = false): PageNode {
  const inside = inMain || isMain(node);
  const children = node.children.filter(
    (child) => !isNode(child) || !(child.hidden || isAround(child, pageText) || (child.tag === 'header' && !inside && !hasHeading(child))),
  );
  return { ...node, children: children.map((child) => (isNode(child) ? prune(child, pageText, inside) : child)) };
}

function hasHeading(node: PageNode) {
  for (const el of walk(node)) if (el.tag === 'h1') return true;
  return false;
}

// ---- finding the article --------------------------------------------------------

const BLOCKS = new Set(
  'address article blockquote dd details div dl dt fieldset figcaption figure h1 h2 h3 h4 h5 h6 header hr li main ol p pre section summary table tbody td tfoot th thead tr ul body caption center'.split(' '),
);
const hasBlock = (node: PageNode): boolean => node.children.some((child) => isNode(child) && (BLOCKS.has(child.tag) || hasBlock(child)));

const MIN_PARAGRAPH = 25;

/** What a paragraph is worth: its length and commas, less its links. */
function paragraphScore(node: PageNode) {
  const text = squash(textOf(node));
  if (text.length < MIN_PARAGRAPH) return 0;
  const commas = text.match(/[,،、，]/g)?.length ?? 0;
  return (1 + Math.min(commas, 10) + Math.min(text.length / 100, 6)) * (1 - linkDensity(node));
}

/** Every block's score: the paragraphs in it. */
function scoreBlocks(node: PageNode, scores: Map<PageNode, number>): number {
  const paragraph = node.tag === 'p' || node.tag === 'pre' || (BLOCKS.has(node.tag) && !hasBlock(node));
  const score = paragraph ? paragraphScore(node) : node.children.reduce((sum, child) => sum + (isNode(child) ? scoreBlocks(child, scores) : 0), 0);
  scores.set(node, score);
  return score;
}

/** The smallest block that still holds nearly everything worth reading, or the page's own <article>. */
function findRoot(page: PageNode): PageNode {
  const scores = new Map<PageNode, number>();
  const total = scoreBlocks(page, scores);
  const score = (node: PageNode) => scores.get(node) ?? 0;

  const mains = [...walk(page)].filter(isMain);
  const best = Math.max(0, ...mains.map(score));
  if (best > total * 0.3) {
    // The innermost one that isn't much poorer: <article> in <main>, and the first when another follows it.
    const rich = mains.filter((node) => score(node) >= best * 0.85);
    return rich.reduce((outer, node) => ([...walk(outer)].includes(node) ? node : outer));
  }

  let root = page;
  for (;;) {
    const child = root.children.filter(isNode).find((c) => score(c) >= total * 0.9);
    if (!child || child.tag === 'p' || child.tag === 'pre') return root;
    root = child;
  }
}

/** Running text comes in blocks at least this long; a home page's teasers are shorter. */
const LONG_BLOCK = 120;
const MIN_ARTICLE = 500;

/** Whether enough of the text is running text to be read on its own. Measured on real pages: two thirds of an article is, a quarter of a home page at most. */
function isArticle(root: PageNode) {
  let prose = 0;
  for (const el of walk(root)) {
    if (!(el.tag === 'p' || el.tag === 'pre' || (BLOCKS.has(el.tag) && !hasBlock(el)))) continue;
    const length = squash(textOf(el)).length * (1 - linkDensity(el));
    if (length >= LONG_BLOCK) prose += length;
  }
  return prose >= MIN_ARTICLE && prose >= squash(textOf(root)).length * 0.35;
}

// ---- rebuilding it from a whitelist -----------------------------------------------

/** Elements the reader draws. Anything else gives way to what it holds. */
const KEPT = new Set(
  'p h2 h3 h4 h5 h6 ul ol li dl dt dd blockquote pre code kbd samp var em strong b i u s del ins mark small sub sup abbr cite q time a img figure figcaption table caption thead tbody tfoot tr th td br hr details summary ruby rt rp bdi bdo'.split(' '),
);
const VOID = new Set(['img', 'br', 'hr']);
const LINKS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
const IMAGES = new Set(['http:', 'https:', 'data:', 'blob:']);
/** Lazy loaders keep the real picture here until it scrolls into view. */
const LAZY_SOURCES = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-hi-res-src'];
/** What a site shows until the real picture is there. */
const PLACEHOLDER = /placeholder|spacer|(blank|transparent|pixel)\.(gif|png)/i;
/** Smaller than this in both directions is a tracking pixel or an icon, not a picture. */
const MIN_IMAGE = 40;

/** An address of the page's, made absolute, if its scheme is one of `allowed`. */
function safeUrl(raw: string | undefined, base: string, allowed: Set<string>) {
  if (!raw?.trim()) return undefined;
  try {
    // The URL parser drops the tabs and newlines that would hide "java\nscript:".
    const url = new URL(raw, base);
    return allowed.has(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The widest picture of a srcset ("a.jpg 400w, b.jpg 800w"). */
export function widestSource(srcset: string | undefined) {
  let best: { url: string; size: number } | undefined;
  // Commas also appear inside addresses, so candidates are split at the one after a size.
  for (const [, url, size] of (srcset ?? '').matchAll(/\s*(\S+)(?:\s+([\d.]+)[wx])?\s*(?:,|$)/g)) {
    const candidate = { url: url.replace(/,$/, ''), size: Number(size ?? 1) };
    if (candidate.url && (!best || candidate.size > best.size)) best = candidate;
  }
  return best?.url;
}

function imageSource(node: PageNode, base: string) {
  const { attrs } = node;
  const lazy = LAZY_SOURCES.map((name) => attrs[name]).find(Boolean) ?? widestSource(attrs['data-srcset']);
  const placeholder = !attrs.src || attrs.src.startsWith('data:');
  const candidates = [attrs.current, placeholder ? lazy : undefined, placeholder ? widestSource(attrs.srcset) : undefined, attrs.src, lazy];
  for (const candidate of candidates) {
    const url = safeUrl(candidate, base, IMAGES);
    // A data: picture may only be a picture.
    if (url && (url.startsWith('data:') ? /^data:image\//i.test(url) : !PLACEHOLDER.test(url))) return url;
  }
  return undefined;
}

const wholeNumber = (value: string | undefined, max: number) => (value && /^\d{1,5}$/.test(value.trim()) && Number(value) > 0 && Number(value) <= max ? String(Number(value)) : undefined);

/** The only attributes that come along, each checked. */
function attributesFor(node: PageNode, base: string): Record<string, string> {
  const { attrs } = node;
  const kept: Record<string, string | undefined> = {
    // For links within the page: footnotes, a table of contents.
    id: attrs.id,
    lang: attrs.lang,
    dir: /^(ltr|rtl|auto)$/i.test(attrs.dir ?? '') ? attrs.dir : undefined,
  };
  if (node.tag === 'a') kept.href = safeUrl(attrs.href, base, LINKS);
  if (node.tag === 'img') {
    kept.src = imageSource(node, base);
    kept.alt = attrs.alt ?? '';
    kept.width = wholeNumber(attrs.width, 10_000);
    kept.height = wholeNumber(attrs.height, 10_000);
  }
  if (node.tag === 'td' || node.tag === 'th') {
    kept.colspan = wholeNumber(attrs.colspan, 100);
    kept.rowspan = wholeNumber(attrs.rowspan, 1000);
  }
  if (node.tag === 'ol') kept.start = wholeNumber(attrs.start, 99_999);
  if (node.tag === 'abbr') kept.title = attrs.title;
  return Object.fromEntries(Object.entries(kept).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

/** A code block's text, with the line breaks its elements stand for. */
function codeText(node: PageNode): string {
  let text = '';
  for (const child of node.children) {
    if (!isNode(child)) text += child;
    else if (child.tag === 'br') text += '\n';
    else {
      const line = BLOCKS.has(child.tag);
      if (line && text && !text.endsWith('\n')) text += '\n';
      text += codeText(child);
      if (line && !text.endsWith('\n')) text += '\n';
    }
  }
  return text;
}

type Built = Array<ArticleNode | string>;

const isEmpty = (built: Built): boolean =>
  built.every((child) => (typeof child === 'string' ? !child.trim() : child.tag !== 'img' && child.tag !== 'hr' && isEmpty(child.children)));

/** Loose text and inline elements between blocks, gathered into paragraphs. */
function paragraphs(built: Built): Built {
  const out: Built = [];
  let run: Built = [];
  const flush = () => {
    if (!isEmpty(run)) out.push({ tag: 'p', attrs: {}, children: run });
    run = [];
  };
  for (const child of built) {
    if (typeof child !== 'string' && BLOCKS.has(child.tag)) {
      flush();
      out.push(child);
    } else run.push(child);
  }
  flush();
  return out;
}

/** Rebuilds a page's element from the whitelist: what isn't on it gives way to its children. */
export function sanitize(node: PageNode | string, base: string): Built {
  if (!isNode(node)) return [node];
  if (node.hidden || DROPPED.has(node.tag)) return [];
  // The page's title is the reader's own h1.
  const tag = node.tag === 'h1' ? 'h2' : node.tag;

  if (tag === 'pre') {
    const text = codeText(node).replace(/^\n+|\s+$/g, '');
    return text ? [{ tag, attrs: attributesFor(node, base), children: [text] }] : [];
  }
  if (tag === 'img') {
    const attrs = attributesFor(node, base);
    const [width, height] = [Number(node.attrs.width) || Infinity, Number(node.attrs.height) || Infinity];
    return attrs.src && !(width < MIN_IMAGE && height < MIN_IMAGE) ? [{ tag, attrs, children: [] }] : [];
  }

  const children = VOID.has(tag) ? [] : node.children.flatMap((child) => sanitize(child, base));
  if (!KEPT.has(tag)) return BLOCKS.has(tag) ? paragraphs(children) : children;
  const attrs = attributesFor(node, base);
  if (!VOID.has(tag) && tag !== 'td' && tag !== 'th' && isEmpty(children)) {
    // An empty anchor may still be where a link of the page points.
    return attrs.id && tag === 'a' ? [{ tag, attrs: { id: attrs.id }, children: [] }] : [];
  }
  // "¶" and "#" beside a heading link to the heading itself.
  if (tag === 'a' && /^[¶#§🔗]$/u.test(squash(textOf(node)))) return [];
  // A link that lost its address reads as text.
  if (tag === 'a' && !attrs.href && !attrs.id) return children;
  // A block inside a paragraph (a figure, say) would be odd but harmless: elements are created, not parsed.
  return [{ tag, attrs, children }];
}

// ---- the title ------------------------------------------------------------------

/** A heading without the "#" that links to it. */
const headingText = (node: ArticleNode) => squash(textOf(node)).replace(/\s*[¶#§]$/, '');

/** "Title | Site" without the site, when what's left still reads like a title. */
function withoutSite(title: string) {
  const parts = title.split(/\s+[|–—·»-]\s+/);
  const first = parts[0].trim();
  return parts.length > 1 && first.length >= 12 ? first : title;
}

function titleOf(info: PageInfo, page: PageNode, root: PageNode) {
  const h1s = (node: PageNode) => [...walk(node)].filter((el) => el.tag === 'h1').map(headingText).filter(Boolean);
  const inside = h1s(root);
  if (inside.length) return inside[0];
  const all = h1s(page);
  if (all.length === 1) return all[0];
  if (info.ogTitle?.trim()) return squash(info.ogTitle);
  // No h1 anywhere: the heading the page's title repeats ("Manual: 2.6. Joins", over "2.6. Joins").
  const title = squash(info.title);
  for (const el of walk(root)) if (/^h[23]$/.test(el.tag) && headingText(el) && title.includes(headingText(el))) return headingText(el);
  return withoutSite(title) || info.url;
}

/** Drops the page's own headline from the top of the content: the reader shows it above. */
function withoutTitle(built: Built, title: string): Built {
  let done = false;
  const strip = (nodes: Built): Built =>
    nodes.flatMap((node) => {
      if (done || typeof node === 'string') return [node];
      if (/^h[23]$/.test(node.tag) && headingText(node) === title) {
        done = true;
        return [];
      }
      return [{ ...node, children: strip(node.children) }];
    });
  return strip(built);
}

/** Drops what trails after the text: topics, "Share", "Report a problem with this page". */
function withoutTail(built: Built): Built {
  const end = built.findLastIndex((node) => {
    if (typeof node === 'string') return !!node.trim();
    if (!/^(p|ul|ol|h[2-6])$/.test(node.tag)) return true;
    const text = squash(textOf(node));
    if (!text) return !isEmpty(node.children);
    return !(text.length < 300 && linkDensity(node) >= 0.5) && !(text.length < 40 && !/[.!?…:"”»)]$/.test(text));
  });
  return built.slice(0, end + 1);
}

/** The article of a page, or undefined when it has none. */
export function extractArticle(page: PageNode, info: PageInfo): Article | undefined {
  const pruned = prune(page, textOf(page).length);
  const root = findRoot(pruned);
  if (!isArticle(root)) return undefined;
  const title = titleOf(info, pruned, root);
  const content = withoutTail(withoutTitle(paragraphs(sanitize({ ...root, tag: 'div' }, info.url)), title));
  if (isEmpty(content)) return undefined;
  const words = squash(textOf({ children: content })).split(' ').length;
  return {
    title,
    author: squash(info.author ?? '').slice(0, 120) || undefined,
    site: squash(info.siteName ?? '') || new URL(info.url).hostname.replace(/^www\./, ''),
    minutes: Math.max(1, Math.round(words / 230)),
    content,
  };
}
