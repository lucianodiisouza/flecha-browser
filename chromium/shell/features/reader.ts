/**
 * Reader Mode, in the page's isolated world: copies the page, has lib/article.ts find the
 * article, and shows it in a modal dialog over the page. The dialog sits in the top layer inside
 * a closed shadow root, so neither side's styles reach the other, the page below keeps its
 * scroll position, address and history, and closing it leaves nothing behind.
 *
 * pageLook.ts injects this the first time and calls flechaReader.toggle().
 */
import { extractArticle, type Article, type ArticleNode, type PageNode } from '../lib/article';
import { FONTS, SIZES, THEMES, WIDTHS, readerOptions, type ReaderOptions } from '../lib/readerOptions';
import { ICONS, type IconName } from '../ui/icons';
import styles from './reader.css';

declare global {
  var flechaReader: { toggle(): Promise<'open' | 'closed' | 'none'> } | undefined;
}

const STORE_KEY = 'reader';

// ---- copying the page ------------------------------------------------------------

const ATTRIBUTES = [
  'id', 'class', 'role', 'itemprop', 'href', 'src', 'srcset', 'alt', 'title', 'width', 'height', 'lang', 'dir', 'start', 'colspan', 'rowspan',
  'data-src', 'data-srcset', 'data-original', 'data-lazy-src', 'data-lazy', 'data-hi-res-src',
];

function copyNode(el: Element): PageNode {
  const attrs: Record<string, string> = {};
  for (const name of ATTRIBUTES) {
    const value = el.getAttribute(name);
    if (value !== null) attrs[name] = value;
  }
  if (el instanceof HTMLImageElement) {
    if (el.complete && el.naturalWidth > 1) {
      attrs.current = el.currentSrc;
      // An icon in all but name: its drawn size says so when the attributes don't.
      attrs.width ??= String(el.naturalWidth);
      attrs.height ??= String(el.naturalHeight);
    } else {
      // Not loaded yet: <picture> keeps its choices in <source>.
      attrs['data-srcset'] ??= [...(el.closest('picture')?.querySelectorAll('source') ?? [])].map((s) => s.srcset || s.dataset.srcset).find(Boolean) ?? '';
    }
  }
  const children: PageNode['children'] = [];
  // Not checkVisibility(): it also calls hidden a wrapper that is display: contents, or what a closed <details> holds.
  const { display, visibility } = getComputedStyle(el);
  const hidden = display === 'none' || visibility !== 'visible';
  if (!hidden) {
    for (const child of el.childNodes) {
      if (child instanceof Element) children.push(copyNode(child));
      else if (child.nodeType === Node.TEXT_NODE && child.nodeValue) children.push(child.nodeValue);
    }
  }
  return { tag: el.localName, attrs, children, hidden };
}

const meta = (...names: string[]) => {
  for (const name of names) {
    const content = document.querySelector<HTMLMetaElement>(`meta[name="${name}"], meta[property="${name}"]`)?.content;
    // article:author is often the address of a profile.
    if (content && !/^https?:/.test(content)) return content;
  }
  return undefined;
};

function readPage(): Article | undefined {
  if (!document.body) return undefined;
  return extractArticle(copyNode(document.body), {
    url: document.baseURI.startsWith('http') ? document.baseURI : location.href,
    title: document.title,
    ogTitle: meta('og:title', 'twitter:title'),
    author: meta('author', 'article:author', 'parsely-author'),
    siteName: meta('og:site_name', 'application-name'),
  });
}

// ---- drawing it --------------------------------------------------------------------

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(...children);
  return el;
}

function icon(name: IconName) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** Article nodes come out of lib/article.ts with whitelisted tags and attributes only. */
function draw(node: ArticleNode | string): Node {
  if (typeof node === 'string') return document.createTextNode(node);
  const el = h(node.tag as 'p', node.attrs, ...node.children.map(draw));
  if (el instanceof HTMLImageElement) {
    (el as HTMLImageElement).loading = 'lazy';
    // A picture the site won't serve leaves its description, not a broken frame.
    el.addEventListener('error', () => el.replaceWith((el as HTMLImageElement).alt));
  }
  // Wide tables scroll on their own instead of stretching the column.
  return node.tag === 'table' ? h('div', { class: 'table' }, el) : el;
}

/** One group of the toolbar: a button per choice, the current one pressed. */
function choices<T extends string>(label: string, all: ReadonlyArray<{ id: T; label: string; text?: string }>, current: T, pick: (id: T) => void) {
  const buttons = all.map(({ id, label: name, text }) => {
    const button = h('button', { type: 'button', title: name, 'aria-label': name, 'aria-pressed': String(id === current), 'data-choice': id }, text ?? '');
    button.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      pick(id);
    });
    return button;
  });
  return h('div', { class: `group ${label.toLowerCase()}`, role: 'group', 'aria-label': label }, ...buttons);
}

let close: (() => void) | undefined;

function show(article: Article, options: ReaderOptions) {
  const host = document.createElement('flecha-reader');
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles);
  root.adoptedStyleSheets = [sheet];

  const page = h('article', { lang: document.documentElement.lang, dir: getComputedStyle(document.body).direction });
  page.append(
    h('header', {}, h('h1', {}, article.title), h('p', { class: 'about' }, [article.author, article.site, `${article.minutes} min read`].filter(Boolean).join(' · '))),
    ...article.content.map(draw),
  );
  // It scrolls, so it takes the focus itself: the arrows and Space work at once.
  const dialog = h('dialog', { 'aria-label': 'Reader Mode', tabindex: '-1' });

  const apply = (patch: Partial<ReaderOptions> = {}) => {
    Object.assign(options, patch);
    dialog.dataset.theme = options.theme;
    dialog.dataset.font = options.font;
    dialog.style.setProperty('--size', `${options.size}px`);
    dialog.style.setProperty('--width', `${WIDTHS.find((w) => w.id === options.width)!.ch}ch`);
    smaller.disabled = options.size === SIZES[0];
    larger.disabled = options.size === SIZES.at(-1);
    if (Object.keys(patch).length) void chrome.storage.local.set({ [STORE_KEY]: options });
  };
  const resize = (step: number) => apply({ size: SIZES[Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(options.size) + step))] });
  const smaller = h('button', { type: 'button', class: 'smaller', title: 'Smaller text', 'aria-label': 'Smaller text' }, 'A');
  const larger = h('button', { type: 'button', class: 'larger', title: 'Larger text', 'aria-label': 'Larger text' }, 'A');
  const done = h('button', { type: 'button', title: 'Back to the page (Esc)', 'aria-label': 'Back to the page' }, icon('close'));
  smaller.addEventListener('click', () => resize(-1));
  larger.addEventListener('click', () => resize(1));

  dialog.append(
    h(
      'div',
      { class: 'bar', role: 'toolbar', 'aria-label': 'Reader Mode' },
      h('div', { class: 'group' }, smaller, larger),
      choices('Width', WIDTHS, options.width, (width) => apply({ width })),
      choices('Font', FONTS, options.font, (font) => apply({ font })),
      choices('Background', THEMES, options.theme, (theme) => apply({ theme })),
      h('div', { class: 'group' }, done),
    ),
    page,
  );
  apply();
  root.append(dialog);

  const listeners = new AbortController();
  const { signal } = listeners;
  close = () => {
    close = undefined;
    listeners.abort();
    dialog.close();
    host.remove();
  };
  done.addEventListener('click', () => close?.());
  // Esc: the dialog's own way out, and the key itself, before the page's shortcuts see it.
  dialog.addEventListener('cancel', (e) => (e.preventDefault(), close?.()));
  for (const type of ['keydown', 'keypress', 'keyup'] as const) {
    addEventListener(
      type,
      (e) => {
        if (type === 'keydown' && e.key === 'Escape') {
          e.preventDefault();
          close?.();
        }
        e.stopImmediatePropagation();
      },
      { capture: true, signal },
    );
  }
  // A link to a place in the article scrolls here instead of moving the page below.
  page.addEventListener('click', (e) => {
    const link = (e.target as Element).closest?.('a');
    if (!link?.hash || link.href.split('#')[0] !== location.href.split('#')[0]) return;
    e.preventDefault();
    root.getElementById(decodeURIComponent(link.hash.slice(1)))?.scrollIntoView({ block: 'start' });
  });
  // Back or forward within a one-page app: the article is no longer this page's.
  const address = location.href;
  (globalThis as { navigation?: EventTarget }).navigation?.addEventListener('currententrychange', () => location.href !== address && close?.(), { signal });

  document.documentElement.append(host);
  dialog.showModal();
  dialog.focus();
}

globalThis.flechaReader ??= {
  async toggle() {
    if (close) {
      close();
      return 'closed';
    }
    const article = readPage();
    if (!article) return 'none';
    const saved = await chrome.storage.local.get(STORE_KEY).catch(() => ({}) as Record<string, unknown>);
    show(article, readerOptions(saved[STORE_KEY]));
    return 'open';
  },
};
