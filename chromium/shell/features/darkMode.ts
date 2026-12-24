/**
 * Dark Mode for a site that has none, in the page's isolated world. The colours are Chromium's
 * own dark ones, element by element: white turns dark and black light, hues stay, and so do
 * photos and whatever is dark already. The background turns them on for the tab
 * (darkSites.ts); this asks for them unless the page is dark by itself (lib/darkMode.ts), and
 * then sees to the pictures and blocks they don't suit (darkMode.css).
 *
 * Chromium runs it before the page's first paint on the sites that get it, and nothing is shown
 * until the colours are there, so the page is never white first.
 *
 * The page is judged before each of its first frames, as its styles and blocks arrive, and later
 * when <html> or <body> changes (a site's own theme switch) or Flecha turns light or dark.
 */
import { PICTURE_SIZE, drawingKind, isDark, isOpaque, outOfStep, pictureKind, turnsLight, type Block, type PictureKind } from '../lib/darkMode';
import styles from './darkMode.css';

/** What became of a page: dark now, dark by itself, waiting for Flecha to be dark, or off. */
export type DarkState = 'on' | 'already' | 'light' | 'off';

/** Flecha's theme; `system` is as macOS says. */
export type DarkTheme = 'system' | 'light' | 'dark';

declare global {
  var flechaDarkMode: { set(on: boolean, theme?: DarkTheme): Promise<DarkState | undefined> } | undefined;
  /** Set before this runs when Flecha's theme is dark whatever macOS's is (flechaIsDark.ts). */
  var flechaIsDark: boolean | undefined;
}

/** On <html>: `wait` until the colours are there, then `on`, or `only` for a page that says it has dark ones but is light; `light` for a moment, to see it without them. */
const ATTRIBUTE = 'flecha-dark';
const STILL = 'flecha-still';
const KEEP = 'flecha-keep';
const PICTURE = 'flecha-picture';
const ICON = 'flecha-icon';
const SHADE = 'flecha-shade';
/** Pages go on building themselves this long after they load. */
const SETTLES_AFTER = 5000;
/** Better a light page than none, if the background doesn't answer. */
const ANSWERS_WITHIN = 1500;
/** At most this long at a time on a page's blocks, in milliseconds. */
const SLICE = 8;
/** A tab out of sight for this long lets go of the colours, as Chromium never puts a tab that has them to sleep. */
const AWAY_AFTER = 10 * 60_000;

const html = document.documentElement;
/** In a frame: it has the colours when its page does, so there is nothing to ask for. */
const inFrame = window !== top;
/** Flecha's look, but in incognito pages, which are told macOS's. */
const prefersDark = matchMedia('(prefers-color-scheme: dark)');
let on = false;
let theme: DarkTheme = globalThis.flechaIsDark ? 'dark' : 'system';
let settled = false;
let queued = false;
let dressing = false;
let dressed = false;
let judged = 0;
let hasDark = false;

const flechaIsDark = () => theme === 'dark' || (theme === 'system' && prefersDark.matches);

// ---- reading the page --------------------------------------------------------------

/** Blocks smaller than this share of the page don't decide anything. */
const MIN_SHARE = 0.04;
const MAX_BLOCKS = 200;

/** A block's own background colour, not the one it was given here. */
const backgroundOf = (el: Element, style = getComputedStyle(el)) => (el.hasAttribute(SHADE) ? 'rgb(200, 200, 200)' : style.backgroundColor);

/** The page's larger blocks and their colours, down to a dozen levels. */
function readBlocks(): Block {
  const width = Math.max(innerWidth, html.scrollWidth);
  const height = Math.max(innerHeight, html.scrollHeight);
  const area = width * height;
  let left = MAX_BLOCKS;

  const childrenOf = (el: Element) => [...(el.shadowRoot?.children ?? []), ...el.children];
  const read = (el: Element, depth: number): Block[] => {
    if (left-- <= 0 || depth > 12 || el.matches('img, video, canvas, iframe, svg, script, style, link')) return [];
    const rect = el.getBoundingClientRect();
    const [x, y] = [rect.x + scrollX, rect.y + scrollY];
    const size = Math.max(0, Math.min(width, x + rect.width) - Math.max(0, x)) * Math.max(0, Math.min(height, y + rect.height) - Math.max(0, y));
    // A wrapper without a box of its own (display: contents, or all its content positioned).
    if (!rect.width || !rect.height) return childrenOf(el).flatMap((child) => read(child, depth + 1));
    if (size < area * MIN_SHARE) return [];
    const style = getComputedStyle(el);
    // Menus and overlays wait at full size, unseen. Once the page has settled, what covers it is a dialog.
    if (style.visibility !== 'visible' || Number(style.opacity) < 0.5 || (settled && style.position === 'fixed')) return [];
    return [{ area: size, background: backgroundOf(el, style), blocks: childrenOf(el).flatMap((child) => read(child, depth + 1)) }];
  };
  const body = document.body;
  return { area, background: 'rgba(0, 0, 0, 0)', blocks: body ? read(body, 0) : [] };
}

/** Runs `read` with another mark on <html>, or none, then puts back the one it has. Nothing of that is painted, nor fades. */
function seenAs<T>(mark: string | undefined, read: () => T): T {
  const own = html.getAttribute(ATTRIBUTE);
  const put = (value: string | null | undefined) => (value ? html.setAttribute(ATTRIBUTE, value) : html.removeAttribute(ATTRIBUTE));
  html.setAttribute(STILL, '');
  put(mark);
  const result = read();
  put(own);
  // Settles the styles before transitions are allowed again.
  void getComputedStyle(html).color;
  html.removeAttribute(STILL);
  return result;
}

/** Whether the page is dark as the site made it: the colours Chromium gives it don't show in computed ones. */
function darkItself() {
  const judge = () => {
    const { colorScheme } = getComputedStyle(html);
    // The page's styles win over its <meta>.
    const schemes = colorScheme === 'normal' ? document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content : colorScheme;
    const knows = /\bdark\b/.test(schemes ?? '');
    return { knows, dark: isDark({ html: backgroundOf(html), body: document.body ? backgroundOf(document.body) : '', hasDark: knows, page: readBlocks() }) };
  };
  // What darkMode.css says of <html> itself does show, but for the mark a page usually has.
  const { knows, dark } = html.hasAttribute(ATTRIBUTE) && html.getAttribute(ATTRIBUTE) !== 'on' ? seenAs(undefined, judge) : judge();
  hasDark = knows;
  // Chromium's colours bring out dark ones a page has ready but doesn't show (light-dark()): it is dark only if it is without them.
  return dark && !knows && asked === 'on' ? seenAs('light', judge).dark : dark;
}

// ---- its colours ---------------------------------------------------------------------

type Wanted = 'on' | 'already' | 'off';
let asked: Wanted | undefined;
let answer: Promise<boolean> = Promise.resolve(true);

/** Asks the background for the colours, or to do without. False where Chromium won't give them. */
function ask(wanted: Wanted) {
  if (wanted !== asked) {
    asked = wanted;
    if (inFrame) return answer;
    answer = Promise.race([
      chrome.runtime.sendMessage({ flecha: 'dark-page', wanted }).then(Boolean, () => false),
      new Promise<boolean>((done) => setTimeout(() => done(false), ANSWERS_WITHIN)),
    ]);
  }
  return answer;
}

/** Whether the page is in Chromium's dark colours now. */
const isColored = () => asked === 'on' && /^on/.test(html.getAttribute(ATTRIBUTE) ?? '');

/** Shows nothing of the page until the background has answered. */
async function cover() {
  html.setAttribute(ATTRIBUTE, 'wait');
  await answer;
  if (html.getAttribute(ATTRIBUTE) === 'wait') html.removeAttribute(ATTRIBUTE);
  if (asked === 'on') void update();
}

/** Judges the page and turns its colours on, or not. Undefined where they can't be. */
async function update(): Promise<DarkState | undefined> {
  judged = performance.now();
  const wanted: Wanted = !on || !flechaIsDark() ? 'off' : darkItself() ? 'already' : 'on';
  if (wanted !== 'on') undress();
  const there = await ask(wanted);
  if (wanted === 'already') return 'already';
  if (wanted === 'off') return on ? 'light' : 'off';
  if (there && asked === 'on' && html.getAttribute(ATTRIBUTE) !== 'wait') {
    const mark = hasDark ? 'only' : 'on';
    if (html.getAttribute(ATTRIBUTE) !== mark) html.setAttribute(ATTRIBUTE, mark);
    dressSoon();
  }
  return there ? 'on' : undefined;
}

/** Before the next frame, so a page that turns out dark is never shown changed. A settled page, once a second at most. */
function updateSoon() {
  if (queued || !on) return;
  queued = true;
  const judge = () =>
    requestAnimationFrame(() => {
      queued = false;
      void update();
    });
  const wait = settled ? judged + 1000 - performance.now() : 0;
  if (wait > 0) setTimeout(judge, wait);
  else judge();
}

/** For a change of theme: sites often fade to their new colours, so the page is judged again after that. */
function updateTheme() {
  updateSoon();
  setTimeout(updateSoon, 600);
}

// ---- its pictures and odd blocks -------------------------------------------------------

/** The page, and the shadow root of every web component in it. Not Reader Mode's (reader.ts), which has its own colours. */
function* roots(root: Document | ShadowRoot = document): Generator<Document | ShadowRoot> {
  yield root;
  for (const el of root.querySelectorAll('*:not(flecha-reader)')) {
    const inner = el instanceof HTMLElement && el.localName.includes('-') ? chrome.dom.openOrClosedShadowRoot(el) : el.shadowRoot;
    if (inner) yield* roots(inner);
  }
}

/** The page's stylesheet doesn't reach into web components: they get its rules too. */
const innerStyles = new CSSStyleSheet();
innerStyles.replaceSync(styles);

const brushOf = (size: number) => new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true })!;

/**
 * The pixels of a picture, scaled down. Throws for one from another site, which a page may show
 * but not read; its canvas can't be read again after that, so each picture has its own.
 */
function pixelsOf(picture: CanvasImageSource) {
  const brush = brushOf(PICTURE_SIZE);
  brush.imageSmoothingQuality = 'medium';
  brush.drawImage(picture, 0, 0, PICTURE_SIZE, PICTURE_SIZE);
  return brush.getImageData(0, 0, PICTURE_SIZE, PICTURE_SIZE).data;
}

/** A computed colour, in whatever notation, as a pixel. */
const brush = brushOf(1);
const pixels = new Map<string, Uint8ClampedArray>();
function pixelOf(color: string) {
  let pixel = pixels.get(color);
  if (!pixel) {
    brush.clearRect(0, 0, 1, 1);
    brush.fillStyle = color;
    brush.fillRect(0, 0, 1, 1);
    pixels.set(color, (pixel = brush.getImageData(0, 0, 1, 1).data));
  }
  return pixel;
}

/** A picture of another site's, read again: from the page's own cache where that site allows it, else by the background. */
async function fetchPicture(src: string) {
  const address = await fetch(src, { cache: 'force-cache', credentials: 'omit' }).then(
    async (response) => URL.createObjectURL(await response.blob()),
    // The background's own request, so only for the kinds a logo or a diagram comes in.
    async () => (/\b(svg|png|gif)\b/i.test(src) && ((await chrome.runtime.sendMessage({ flecha: 'dark-picture', src })) as string | undefined)) || '',
  );
  const picture = new Image(PICTURE_SIZE, PICTURE_SIZE);
  picture.src = address;
  await picture.decode().finally(() => URL.revokeObjectURL(address));
  return pixelsOf(picture);
}

interface Look {
  kind?: PictureKind;
  opaque: boolean;
}
/** A photo, and what is taken for one unread. */
const PHOTO: Look = { opaque: true };
const looks = new Map<string, Promise<Look>>();

/** What a picture is, by its address, from `img` where the page has it as an image. JPEGs are photos. */
function lookAt(src: string, img?: HTMLImageElement) {
  let look = looks.get(src);
  if (!look) {
    const read = async () => {
      try {
        if (img) return pixelsOf(img);
      } catch {
        // Another site's.
      }
      return fetchPicture(src);
    };
    look = /\.jpe?g\b|^data:image\/jpe?g/i.test(src) ? Promise.resolve(PHOTO) : read().then((data) => ({ kind: pictureKind(data), opaque: isOpaque(data) }), () => ({ opaque: false }));
    looks.set(src, look);
  }
  return look;
}

/** A small picture on white is an icon or a flag, and doesn't glare. */
const suits = (el: HTMLElement, kind: PictureKind | undefined) => !!kind && isColored() && !(kind === 'paper' && Math.max(el.offsetWidth, el.offsetHeight) < 100);

/** What was looked at: images by their address, canvases a few times, as they are drawn. Everything is looked at again when a stylesheet arrives. */
let seen = new WeakMap<Element, string | number>();
const CANVAS_LOOKS = 5;

/** Marks an image by what it is. */
async function dressImage(img: HTMLImageElement) {
  const src = img.currentSrc;
  if (!img.complete || !img.naturalWidth || seen.get(img) === src || img.offsetWidth < 8 || img.offsetHeight < 8) return;
  seen.set(img, src);
  const { kind } = await lookAt(src, img);
  if (kind && suits(img, kind)) img.setAttribute(PICTURE, kind);
  else img.removeAttribute(PICTURE);
}

/** Marks a block with a picture behind it: like an image if it holds nothing else, or left as it is if its text is on a photo. */
async function dressBackground(el: HTMLElement, src: string) {
  const { kind, opaque } = await lookAt(src);
  const text = (el.textContent ?? '').trim().length;
  if (kind && !text && suits(el, kind)) el.setAttribute(PICTURE, kind);
  // Not with much text on it, nor the page's own: all that is on it would stay light too.
  else if (opaque && text < 600 && isColored() && el !== html && el !== document.body) el.setAttribute(KEEP, '');
}

/** Chromium leaves canvases alone: a chart drawn dark, or a whiteboard that fills the window, is seen to here. */
function dressCanvas(canvas: HTMLCanvasElement) {
  const area = canvas.offsetWidth * canvas.offsetHeight;
  const times = Number(seen.get(canvas) ?? 0);
  if (area < 2500 || times >= CANVAS_LOOKS || canvas.hasAttribute(PICTURE)) return;
  seen.set(canvas, times + 1);
  try {
    const kind = pictureKind(pixelsOf(canvas), area > (innerWidth * innerHeight) / 2);
    if (kind) canvas.setAttribute(PICTURE, kind);
  } catch {
    // It has something of another site's in it.
  }
}

/** Chromium sees to an SVG in the page only up to this size, as an icon. */
const ICON_SIZE = 64;
const MAX_SHAPES = 100;

/** Marks a drawing by what it is: a logo, a chart. */
function dressDrawing(svg: SVGSVGElement) {
  seen.set(svg, '');
  const { width, height } = svg.getBoundingClientRect();
  if (Math.max(width, height) <= ICON_SIZE || svg.parentElement?.closest('svg')) return;
  const shapes = [...svg.querySelectorAll('path, rect, circle, ellipse, polygon, polyline, line, text, use')].slice(0, MAX_SHAPES).flatMap((shape) => {
    const box = shape.getBoundingClientRect();
    const { fill, stroke } = getComputedStyle(shape);
    // Not a gradient or a pattern, whose colours are elsewhere. A line has no inside.
    return [shape.localName === 'line' ? 'none' : fill, stroke].filter((color) => color !== 'none' && !color.startsWith('url(')).map((color) => ({ color: pixelOf(color), share: Math.max(1, box.width * box.height) / (width * height) }));
  });
  const kind = drawingKind(shapes);
  if (kind) svg.setAttribute(PICTURE, kind);
}

const BLOCKS = 'html, body, div, section, header, footer, nav, main, aside, article, figure, ul, li, table, tr, td, th, pre, code, p, a, i, span, mark, button, input, label, h1, h2, h3, h4';

/** An icon cut out of a dark background, which Chromium leaves dark. */
const isDarkIcon = (style: CSSStyleDeclaration) => style.maskImage.includes('url(') && turnsLight(pixelOf(style.backgroundColor));

/** The mark a block needs, if its icon is dark or its text would turn light over something that stays light. */
function markFor(el: HTMLElement): [name: string, value: string] | undefined {
  const style = getComputedStyle(el);
  if (isDarkIcon(style)) return [PICTURE, 'ink'];
  if (el.offsetWidth <= ICON_SIZE) {
    const sides = ['before', 'after'].filter((side) => isDarkIcon(getComputedStyle(el, `::${side}`)));
    if (sides.length) return [ICON, sides.join(' ')];
  }
  const area = el.offsetWidth * el.offsetHeight;
  const [, src] = /url\("([^"]+)"\)/.exec(style.backgroundImage) ?? [];
  // Chromium sees to small ones itself.
  if (src && Math.max(el.offsetWidth, el.offsetHeight) > ICON_SIZE && area >= 1000) return void dressBackground(el, src);
  if (style.backgroundColor === 'rgba(0, 0, 0, 0)') return undefined;
  const color = pixelOf(style.backgroundColor);
  const step = outOfStep(color, pixelOf(style.color));
  if (!step) return undefined;
  return step === 'keep' && area < (innerWidth * innerHeight) / 4 ? [KEEP, ''] : [SHADE, `rgb(${[...color].slice(0, 3).map((c) => Math.round(c * 0.3)).join(', ')})`];
}

async function dress() {
  if (!isColored()) return;
  const waiting: HTMLElement[] = [];
  dressed = true;
  for (const root of roots()) {
    if (root instanceof ShadowRoot && !root.adoptedStyleSheets.includes(innerStyles)) {
      root.adoptedStyleSheets.push(innerStyles);
      building.observe(root, { childList: true, subtree: true });
    }
    root.querySelectorAll('canvas').forEach(dressCanvas);
    for (const img of root.querySelectorAll('img')) if (seen.get(img) !== img.currentSrc) void dressImage(img);
    for (const svg of root.querySelectorAll('svg')) if (!seen.has(svg)) dressDrawing(svg);
    // Until the page is there its styles aren't either.
    if (document.readyState !== 'loading') for (const el of root.querySelectorAll<HTMLElement>(BLOCKS)) if (!seen.has(el)) waiting.push(el);
  }
  // Taken from the end, so the top of the page goes first.
  waiting.reverse();
  // A long page a piece at a time, a few milliseconds each, and all of a piece read before any of it changes.
  while (waiting.length && isColored()) {
    const marks: [HTMLElement, string, string][] = [];
    for (const from = performance.now(); waiting.length && performance.now() - from < SLICE; ) {
      const el = waiting.pop()!;
      seen.set(el, '');
      const mark = markFor(el);
      if (mark) marks.push([el, ...mark]);
    }
    for (const [el, name, value] of marks) el.setAttribute(name, value);
    await new Promise((next) => setTimeout(next));
  }
}

function undress() {
  html.removeAttribute(ATTRIBUTE);
  if (!dressed) return;
  dressed = false;
  seen = new WeakMap();
  for (const root of roots()) for (const name of [KEEP, PICTURE, ICON, SHADE]) for (const el of root.querySelectorAll(`[${name}]`)) el.removeAttribute(name);
}

function dressSoon() {
  if (dressing || !isColored()) return;
  dressing = true;
  setTimeout(() => void dress().finally(() => (dressing = false)), settled ? 1000 : 100);
}

// ---- following it --------------------------------------------------------------------

const building = new MutationObserver(() => {
  if (!settled) updateSoon();
  dressSoon();
});
const themed = new MutationObserver((changes) => {
  if (changes.some((change) => !change.attributeName?.startsWith('flecha-'))) updateTheme();
});

/** Lets go of the colours once the page has been out of sight for long, and takes them back before it is seen again. */
let leaving: ReturnType<typeof setTimeout> | undefined;
let away = false;
function followSight() {
  clearTimeout(leaving);
  if (document.hidden && asked === 'on') {
    leaving = setTimeout(() => {
      away = true;
      void ask('off');
    }, AWAY_AFTER);
  } else if (away) {
    away = false;
    void update();
    if (asked === 'on') void cover();
  }
}

function watch() {
  building.observe(document, { childList: true, subtree: true });
  themed.observe(html, { attributes: true });
  // Stylesheets and pictures that arrive late: their load events don't bubble, but they can be captured.
  document.addEventListener(
    'load',
    (e) => {
      if (e.target instanceof HTMLLinkElement) {
        seen = new WeakMap();
        updateSoon();
      }
      if (e.target instanceof HTMLLinkElement || e.target instanceof HTMLImageElement) dressSoon();
    },
    true,
  );
  document.addEventListener('DOMContentLoaded', () => {
    themed.observe(document.body, { attributes: true });
    updateSoon();
  });
  const loaded = () => {
    themed.observe(document.body, { attributes: true });
    updateSoon();
    setTimeout(() => {
      settled = true;
      void update();
    }, SETTLES_AFTER);
  };
  if (document.readyState === 'complete') loaded();
  else addEventListener('load', loaded, { once: true });
  prefersDark.addEventListener('change', () => (void update(), updateTheme()));
  document.addEventListener('visibilitychange', followSight);
}

if (html instanceof HTMLHtmlElement && !globalThis.flechaDarkMode) {
  globalThis.flechaDarkMode = {
    set(next, nextTheme = theme) {
      [on, theme] = [next, nextTheme];
      // The tab may have lost the colours since: a page kept from before (back and forward) asks again.
      asked = undefined;
      return update();
    },
  };
  watch();
  void globalThis.flechaDarkMode.set(true);
  // Run before the page's first paint, unlike in a page that was open already.
  if (!inFrame && document.readyState === 'loading' && asked === 'on') void cover();
}
