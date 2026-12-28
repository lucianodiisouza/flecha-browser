/**
 * A page of a copy: what it uses and links to, and its HTML with the addresses replaced. parse5
 * reads and writes the HTML as browsers do.
 *
 * Scripts are left out. The page is saved as it stood once they had run, and from the disk they
 * would only do harm: module scripts and fetch() are refused there, so an app that draws itself
 * again ends on an error or an empty page, routers find no page at file:///Users/…, and trackers
 * get another chance. Videos get the browser's own controls instead of the player's.
 *
 * Opening a copy asks nothing of the web: a policy at the top of each page allows only files. What
 * wasn't saved keeps its web address in the HTML, and links go there when clicked. The policy can't
 * tell the copy's files from others, so no address stays that isn't the web's, the page's own data
 * or one written here: `file://server/a.png` would have Windows sign in to that server.
 */
import { defaultTreeAdapter as tree, html, parse, parseFragment, serialize, type DefaultTreeAdapterTypes as Tree } from 'parse5';
import { parseSrcset, stringifySrcset } from 'srcset';
import { pageKey, type CapturedPage, type CopyLink, type CopyRef, type LeftOut, type RefKind } from '../shared/siteCopy';
import { readCss } from './siteCopyCss';

/** What the copy has, as addresses from the page being written. */
export interface Saved {
  file(ref: CopyRef): string | undefined;
  /** The text of a saved SVG file, for the drawings a page takes out of one. */
  text(url: string): string | undefined;
  frame(number: number): string | undefined;
  why(url: string): LeftOut | undefined;
}

export interface Html {
  refs: CopyRef[];
  links: CopyLink[];
  /** Frames whose content wasn't captured: another service's player, mostly. */
  outside: string[];
  /** The page as it can be written now; `last` puts a link in place of the videos that aren't there. */
  write(saved: Saved, last: boolean): string;
}

const FILES = "'self' file: data: blob:";
const POLICY = `default-src ${FILES}; style-src ${FILES} 'unsafe-inline'; script-src 'none'; object-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'`;

/** Where scripts that load pictures late keep the real address. */
const LAZY = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy', 'data-url'];
const LAZY_SETS = ['data-srcset', 'data-lazy-srcset'];
/** Hints and services that only mean something on the web. */
const WEB_ONLY = /^(preload|prefetch|modulepreload|preconnect|dns-prefetch|prerender|manifest|pingback|expect)$/;

const REASONS: Record<LeftOut, string> = {
  protected: 'it is protected against copying',
  platform: 'its site doesn’t allow copies',
  live: 'it is a live stream',
  tooBig: 'it is over the size limit',
  turnedOff: 'videos were turned off',
  failed: 'it couldn’t be downloaded',
};

/** Attributes that hold an address, on whichever element. */
const ADDRESS = /^(src|href|data|poster|action|formaction|background|cite|longdesc|codebase|classid|archive|manifest|profile|lowsrc|dynsrc)$/;
/** SVG's attributes that may name a file as a stylesheet does. */
const PAINT = /^(fill|stroke|filter|mask|clip-path|cursor|marker(-\w+)?)$/;
const PICTURE = /\.(svg|png|jpe?g|gif|webp|avif)$/i;

type Element = Tree.Element;
const get = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value;
const set = (el: Element, name: string, value: string | undefined) => {
  const attr = el.attrs.find((a) => a.name === name);
  if (value === undefined) el.attrs = el.attrs.filter((a) => a.name !== name);
  else if (attr) attr.value = value;
  else el.attrs.push({ name, value });
};
/** Marks a link that stays on the web even when its page is saved. */
const ON_THE_WEB = 'rel="external noreferrer"';
const isElement = (node: Tree.Node): node is Element => 'tagName' in node;
const children = (node: Tree.Node): Tree.ChildNode[] => ('content' in node ? (node.content as Tree.DocumentFragment).childNodes : 'childNodes' in node ? node.childNodes : []);

function* elements(node: Tree.Node): Generator<Element> {
  // A copy of the list: handling an element may remove it.
  for (const child of [...children(node)]) {
    if (isElement(child)) yield child;
    yield* elements(child);
  }
}

function textOf(node: Tree.Node): string {
  if ('value' in node && node.nodeName === '#text') return node.value;
  return children(node).map(textOf).join('');
}

const setText = (el: Element, value: string) => {
  el.childNodes = [];
  tree.insertText(el, value);
};

/** One element from HTML written here; what comes from the page goes in through set and setText. */
const make = (markup: string) => {
  const el = parseFragment(markup).childNodes[0] as Element;
  tree.detachNode(el);
  return el;
};

export function readHtml(page: CapturedPage, date: string): Html {
  const doc = parse(page.html);
  const refs = new Map<string, CopyRef>();
  const links: CopyLink[] = [];
  const outside: string[] = [];
  const edits: Array<(saved: Saved, last: boolean) => void> = [];
  /** Drawings from other SVG files: a page on the disk may not reach into them, so they come in. */
  const sprites = make('<svg style="display:none" aria-hidden="true"></svg>');

  const abs = (address: string | undefined): string | undefined => {
    if (!address?.trim()) return undefined;
    try {
      const url = new URL(address.trim(), page.base);
      return /^https?:$/.test(url.protocol) ? url.href : undefined;
    } catch {
      return undefined;
    }
  };
  const use = (address: string | undefined, kind: RefKind): CopyRef | undefined => {
    const url = abs(address);
    if (!url) return undefined;
    const ref = { url: url.replace(/#.*/s, ''), kind };
    refs.set(`${kind} ${ref.url}`, ref);
    return ref;
  };
  /** Makes an element's addresses whole, and takes out those that lead neither to the web nor into the page. */
  const tidy = (el: Element) => {
    el.attrs = el.attrs.filter((attr) => {
      if (!ADDRESS.test(attr.name) || !attr.value.trim() || attr.value.startsWith('#')) return true;
      const url = URL.parse(attr.value, page.base);
      if (url && /^https?:$/.test(url.protocol)) attr.value = url.href;
      // A blob: is dead outside its page, and tells of a video that a player fed.
      else return !!url && (/^(data|blob):$/.test(url.protocol) || (/^(a|area)$/.test(el.tagName) && /^(mailto|tel|sms):$/.test(url.protocol)));
      return true;
    });
  };
  /**
   * <embed> and <object> would open a file as a document of its own, out of reach of this page's
   * policy: an SVG's scripts would run. A picture becomes an <img>, where they never do, and the
   * rest a link.
   */
  const embedded = (el: Element) => {
    const address = get(el, el.tagName === 'embed' ? 'src' : 'data');
    const url = abs(address);
    const picture = /^image\//i.test(get(el, 'type') ?? '') || /^data:image\//i.test(address ?? '') || (url && PICTURE.test(new URL(url).pathname));
    if (!picture && !url) return;
    for (const name of ['src', 'data', 'type']) set(el, name, undefined);
    el.childNodes = [];
    el.tagName = el.nodeName = picture ? 'img' : 'a';
    if (picture) return set(el, 'src', address);
    use(url, 'document');
    set(el, 'href', url);
    tree.insertText(el, get(el, 'title') || get(el, 'aria-label') || new URL(url!).pathname.split('/').at(-1) || new URL(url!).host);
  };
  /** An attribute that holds a file's address. */
  const file = (el: Element, name: string, kind: RefKind) => {
    const ref = use(get(el, name), kind);
    if (ref) edits.push((saved) => set(el, name, saved.file(ref) ?? ref.url));
  };
  const offers = [...elements(doc)].filter((el) => /^(video|audio|source)$/.test(el.tagName)).map((el) => abs(get(el, 'src')));
  /** Playlists no element names: those of players that feed their video themselves. */
  const streams = page.streams.filter((url) => !offers.includes(url));
  const styles = (css: string, put: (css: string) => void) => {
    const read = readCss(css, page.base);
    for (const ref of read.refs) refs.set(`${ref.kind} ${ref.url}`, ref);
    edits.push((saved) => put(read.write((ref) => saved.file(ref))));
  };
  /** In place of a video or a frame that stays on the web: its picture, and a link to it. */
  const card = (el: Element, to: string, what: string, why: LeftOut | undefined, poster?: string) => {
    if (!el.parentNode) return;
    const link = make(
      `<a target="_blank" ${ON_THE_WEB} style="display:inline-block;max-width:100%;box-sizing:border-box;padding:12px 14px;border:1px solid #8886;border-radius:8px;font:14px/1.4 system-ui,sans-serif;color:inherit;text-decoration:none"></a>`,
    );
    set(link, 'href', to);
    if (poster) {
      const image = make('<img alt="" style="display:block;max-width:100%;height:auto;margin-bottom:8px;border-radius:4px">');
      set(image, 'src', poster);
      tree.appendChild(link, image);
    }
    tree.insertText(link, `${what} left on ${new URL(to).host}${why ? `: ${REASONS[why]}` : ''}. Open it there.`);
    tree.insertBefore(el.parentNode, link, el);
    tree.detachNode(el);
  };

  const image = (el: Element) => {
    const placeholder = !abs(get(el, 'src'));
    const lazy = LAZY.map((name) => get(el, name)).find((value) => abs(value));
    const list = candidates(get(el, 'srcset') ?? LAZY_SETS.map((name) => get(el, name)).find(Boolean));
    const shown = abs(get(el, 'data-flecha-src'));
    // One size of each picture: the one on screen, or the best the page offers.
    const chosen = list.find((c) => abs(c.url) === shown) ?? (shown ? undefined : best(list));
    const ref = use(shown ?? chosen?.url ?? (placeholder ? lazy : get(el, 'src')), 'image');
    if (!ref) return;
    edits.push((saved) => {
      const local = saved.file(ref);
      set(el, 'src', local ?? ref.url);
      // The width stays: with `sizes`, it says how large the picture is drawn.
      set(el, 'srcset', local && chosen?.width ? stringifySrcset([{ url: local, width: chosen.width }]) : undefined);
    });
    for (const name of [...LAZY, ...LAZY_SETS]) set(el, name, undefined);
    const picture = el.parentNode;
    if (!picture || !isElement(picture) || picture.tagName !== 'picture') return;
    for (const source of picture.childNodes.filter(isElement)) {
      if (source.tagName !== 'source') continue;
      const candidate = best(candidates(get(source, 'srcset') ?? get(source, 'data-srcset')));
      const other = get(source, 'media') && use(candidate?.url, 'image');
      // The same picture in another format: one is enough.
      if (!other) {
        tree.detachNode(source);
        continue;
      }
      edits.push((saved) => {
        const local = saved.file(other);
        if (local) set(source, 'srcset', stringifySrcset([{ url: local, width: candidate!.width }]));
        else tree.detachNode(source);
      });
    }
  };

  const media = (el: Element) => {
    const what = el.tagName === 'video' ? 'Video' : 'Sound';
    const sources = el.childNodes.filter(isElement).filter((c) => c.tagName === 'source');
    const offered = [get(el, 'data-flecha-src'), get(el, 'src'), ...sources.map((s) => get(s, 'src'))].map(abs).filter((u) => u !== undefined);
    const plain = offered.find((u) => !isStream(u) && !sources.some((s) => abs(get(s, 'src')) === u && /mpegurl|dash/i.test(get(s, 'type') ?? '')));
    const why = get(el, 'data-flecha-why') as LeftOut | undefined;
    // A player that feeds the video itself leaves only a blob: address; its playlist was seen passing.
    const stream = plain || why ? undefined : (offered.find(isStream) ?? streams.shift());
    const ref = why ? undefined : use(plain ?? stream, plain ? 'media' : 'stream');
    const poster = use(get(el, 'poster'), 'image');
    const drawn = get(el, 'poster')?.startsWith('data:') ? get(el, 'poster') : undefined;
    // A video the page never gave an address has nothing to show, or to say.
    const empty = !ref && !why && !get(el, 'src') && !sources.length;
    edits.push((saved, last) => {
      const local = ref && saved.file(ref);
      if (poster) set(el, 'poster', saved.file(poster) ?? poster.url);
      if (last && !local && !empty) {
        const reason = why ?? (ref && saved.why(ref.url)) ?? (ref ? 'failed' : saved.why(page.url));
        return card(el, page.url, what, reason, poster ? saved.file(poster) : drawn);
      }
      if (!ref) return;
      set(el, 'src', local ?? ref.url);
      set(el, 'controls', '');
      if (!get(el, 'autoplay')) set(el, 'preload', 'metadata');
      for (const source of sources) tree.detachNode(source);
    });
  };

  const link = (el: Element) => {
    const href = get(el, 'href');
    if (href === undefined || href.startsWith('#')) return;
    if (/^\s*javascript:/i.test(href)) return set(el, 'href', undefined);
    const url = abs(href);
    if (!url) return;
    const hash = new URL(url).hash;
    if (hash && pageKey(url) === pageKey(page.url)) return set(el, 'href', hash);
    set(el, 'href', url);
    const text = (textOf(el).trim() || get(el, 'aria-label') || get(el, 'title') || '').replace(/\s+/g, ' ').slice(0, 80);
    const method = get(el, 'data-method') ?? get(el, 'data-turbo-method') ?? 'get';
    links.push({ url, text, ...(method.toLowerCase() !== 'get' || get(el, 'data-confirm') !== undefined ? { acts: true } : {}) });
  };

  const drawing = (el: Element) => {
    const href = get(el, 'href');
    const ref = href?.startsWith('#') ? undefined : use(href, 'image');
    const id = href?.split('#')[1];
    if (!ref || !id) return;
    edits.push((saved) => {
      const text = saved.text(ref.url);
      const symbol = text && [...elements(parseFragment(text))].find((e) => get(e, 'id') === id);
      if (!symbol || !inert(symbol)) return set(el, 'href', `${ref.url}#${id}`);
      const name = `copied-${pageKey(ref.url).replace(/\W+/g, '-')}-${id}`;
      if (!sprites.childNodes.some((n) => isElement(n) && get(n, 'id') === name)) {
        set(symbol, 'id', name);
        tree.detachNode(symbol);
        tree.appendChild(sprites, symbol);
      }
      set(el, 'href', `#${name}`);
    });
  };

  for (const el of elements(doc)) {
    const detach = () => tree.detachNode(el);
    tidy(el);
    if (el.tagName === 'embed' || el.tagName === 'object') embedded(el);
    const tag = el.tagName;
    // An SVG animation can give an address to the element it is in.
    if (tag === 'base' || tag === 'script' || tag === 'noscript' || (/^(set|animate\w*)$/i.test(tag) && el.attrs.some((a) => /^(from|to|by|values)$/.test(a.name) && /url|[:/\\]/i.test(a.value)))) {
      detach();
      continue;
    }
    // A file has no origin to compare with, and what it had to match has been rewritten.
    for (const name of ['integrity', 'crossorigin', 'nonce', 'ping', 'attributionsrc']) set(el, name, undefined);
    el.attrs = el.attrs.filter((a) => !/^on/i.test(a.name));
    for (const attr of el.attrs) {
      // Whatever takes an address has one of these, or is written with an escape.
      if ((attr.name === 'style' || PAINT.test(attr.name)) && /[("'\\]/.test(attr.value)) styles(attr.value, (text) => (attr.value = text));
    }

    if (tag === 'img') image(el);
    else if (tag === 'video' || tag === 'audio') media(el);
    else if (tag === 'a' || tag === 'area') link(el);
    else if (tag === 'use') drawing(el);
    else if (tag === 'image' || tag === 'feImage') file(el, 'href', 'image');
    else if (tag === 'track') file(el, 'src', 'track');
    else if (tag === 'style') styles(textOf(el), (text) => setText(el, text));
    else if (tag === 'form') set(el, 'action', abs(get(el, 'action')) ?? page.url);
    else if (tag === 'input') {
      const type = get(el, 'type')?.toLowerCase();
      if (type === 'image') file(el, 'src', 'image');
      // Forms don't work in a copy, and these hold the session's keys.
      if (type === 'hidden' || type === 'password') set(el, 'value', undefined);
    } else if (tag === 'meta') {
      if (get(el, 'http-equiv') !== undefined || get(el, 'charset') !== undefined || /^(referrer|csrf-.*)$/i.test(get(el, 'name') ?? '')) detach();
    } else if (tag === 'link') {
      const rel = (get(el, 'rel') ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('stylesheet')) file(el, 'href', 'style');
      else if (rel.some((r) => /icon$/.test(r))) file(el, 'href', 'image');
      else if (rel.some((r) => WEB_ONLY.test(r))) detach();
      else set(el, 'href', abs(get(el, 'href')) ?? get(el, 'href'));
    } else if (tag === 'iframe' || tag === 'frame') {
      const number = Number(get(el, 'data-flecha-frame') ?? -1);
      const url = abs(get(el, 'src'));
      set(el, 'srcdoc', undefined);
      if (!page.frames[number]) url ? outside.push(url) : detach();
      edits.push((saved, last) => {
        const local = saved.frame(number);
        if (local) set(el, 'src', local);
        else if (url && last) card(el, url, 'Content', saved.why(url));
      });
    }
    if (get(el, 'background') && /^(body|table|t[dhr])$/.test(tag)) file(el, 'background', 'image');
    el.attrs = el.attrs.filter((a) => !a.name.startsWith('data-flecha-'));
  }

  // What was wanted of these has been read, and is written back from the copy's own files.
  for (const el of elements(doc)) for (const name of ['srcset', 'imagesrcset']) set(el, name, undefined);

  const [html] = doc.childNodes.filter(isElement);
  const [head, body] = ['head', 'body'].map((name) => html.childNodes.filter(isElement).find((e) => e.tagName === name));
  const first = head?.childNodes[0];
  for (const markup of ['<meta charset="utf-8">', '<meta http-equiv="Content-Security-Policy">', '<meta name="referrer" content="no-referrer">']) {
    const meta = make(markup);
    if (get(meta, 'http-equiv')) set(meta, 'content', POLICY);
    if (!head) continue;
    if (first) tree.insertBefore(head, meta, first);
    else tree.appendChild(head, meta);
  }
  if (head) tree.insertBefore(html, tree.createCommentNode(` Saved from ${page.url.replace(/--/g, '%2D%2D')} on ${date} with Flecha `), head);

  return {
    refs: [...refs.values()],
    links,
    outside,
    write(saved, last) {
      for (const edit of edits) edit(saved, last);
      if (body && sprites.childNodes.length && !sprites.parentNode) {
        if (body.childNodes[0]) tree.insertBefore(body, sprites, body.childNodes[0]);
        else tree.appendChild(body, sprites);
      }
      return serialize(doc);
    },
  };
}

/**
 * Leaves of a drawing from another file only what draws: it comes in as the page is written, after
 * everything else was gone through. False when the element itself is something else.
 */
function inert(root: Element): boolean {
  const draws = (el: Element) => el.namespaceURI === html.NS.SVG && !/^(script|style|foreignobject|set|animate\w*)$/i.test(el.tagName);
  if (!draws(root)) return false;
  for (const el of [root, ...elements(root)]) {
    if (!draws(el)) tree.detachNode(el);
    else {
      el.attrs = el.attrs.filter(({ name, value }) => {
        if (/^on/i.test(name)) return false;
        if (ADDRESS.test(name)) return /^(#|data:image\/)/i.test(value);
        // Its own gradients and masks, by their names.
        return !(name === 'style' || PAINT.test(name)) || !/[("'\\]/.test(value.replace(/url\(#[\w-]+\)|\b(rgba?|hsla?)\([\d.,%\s/]+\)/g, ''));
      });
    }
  }
  return true;
}

const isStream = (url: string) => /\.(m3u8|mpd)$/i.test(new URL(url).pathname);

function candidates(srcset: string | undefined) {
  return srcset ? parseSrcset(srcset).filter((c) => c.url) : [];
}

/** The largest a big screen makes use of; larger ones only when there is nothing else. */
function best(list: ReturnType<typeof candidates>) {
  const size = (c: (typeof list)[0]) => c.width ?? (c.density ?? 1) * 1000;
  const fits = list.filter((c) => size(c) <= 2560);
  if (fits.length) return fits.reduce((a, b) => (size(b) > size(a) ? b : a));
  return list.length ? list.reduce((a, b) => (size(b) < size(a) ? b : a)) : undefined;
}

const UNESCAPE: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&nbsp;': '\u00a0' };

/**
 * Points a written page's links at the pages and documents saved since. parse5 escapes `<`, `>`
 * and `"` in every attribute, so a tag ends at the first `>` and a value at the first `"`.
 */
export function relink(html: string, local: (url: string) => string | undefined): string {
  return html.replace(/<(?:a|area)\s[^<>]*>/g, (tag) =>
    tag.includes(ON_THE_WEB) ? tag : tag.replace(/(\shref=")(https?:[^"]*)"/, (all, start: string, value: string) => {
      const to = local(value.replace(/&\w+;/g, (e) => UNESCAPE[e] ?? e));
      return to === undefined ? all : `${start}${to.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
    }),
  );
}
