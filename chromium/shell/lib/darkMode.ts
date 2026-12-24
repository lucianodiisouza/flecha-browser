/**
 * Dark Mode for sites that have none, without a browser: which sites get it, whether a page is
 * dark already, from the colours of its larger blocks, and which blocks and pictures Chromium's
 * dark colours don't suit. features/darkMode.ts reads all that from the page;
 * features/darkSites.ts turns the colours on.
 */

/** The settings that decide, as in BrowserState. */
export interface DarkChoices {
  darkPages?: boolean;
  darkSites?: Record<string, boolean>;
  theme?: 'system' | 'light' | 'dark';
}

/** The site a page's choice is kept for (without `www.`), if it can have one. */
export function darkSiteOf(url: string | undefined) {
  // Not an IPv6 address: Chromium's match patterns don't all take one.
  const host = url && /^https?:/.test(url) && URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : '';
  return /^[a-z0-9._-]+$/.test(host) ? host : undefined;
}

/** Whether a page gets Dark Mode when Flecha is dark: the site's own choice, else the one for every site. */
export function darkFor({ darkPages, darkSites }: DarkChoices, url: string | undefined) {
  const site = darkSiteOf(url);
  return !!site && (darkSites?.[site] ?? !!darkPages);
}

const patterns = (site: string) => (/[a-z]\w*$/.test(site) && site.includes('.') ? [`*://${site}/*`, `*://www.${site}/*`] : [`*://${site}/*`]);

/** The match patterns of the pages that get it, or undefined for none. */
export function darkMatches({ darkPages, darkSites = {} }: DarkChoices): { matches: string[]; excludeMatches: string[] } | undefined {
  const chosen = (on: boolean) => Object.keys(darkSites).filter((site) => darkSites[site] === on).sort().flatMap(patterns);
  if (darkPages) return { matches: ['http://*/*', 'https://*/*'], excludeMatches: chosen(false) };
  const matches = chosen(true);
  return matches.length ? { matches, excludeMatches: [] } : undefined;
}

// ---- is it dark already? ---------------------------------------------------------

/**
 * How light a computed colour looks, from 0 (black) to 1 (white), and how opaque it is.
 * Chromium computes plain colours to rgb() and keeps the newer notations as they were written.
 */
export function lightness(color: string): { light: number; alpha: number } | undefined {
  const [, name, inside] = /^([a-z]+)\((.+)\)$/.exec(color.trim()) ?? [];
  if (!name) return undefined;
  const space = name === 'color' ? inside.split(' ')[0] : name;
  const parts = inside.replace(/^[a-z][\w-]*\s+/, '').split(/[\s,/]+/).filter(Boolean);
  const value = (part: string | undefined, percent: number) => (!part || part === 'none' ? 0 : part.endsWith('%') ? (parseFloat(part) / 100) * percent : parseFloat(part));
  const alpha = parts.length > 3 ? value(parts[3], 1) : 1;
  let light: number;
  if (space === 'oklch' || space === 'oklab') light = value(parts[0], 1);
  else if (space === 'lch' || space === 'lab') light = value(parts[0], 100) / 100;
  else {
    const scale = name === 'color' ? 1 : 255;
    const [r, g, b] = parts.map((part) => {
      const c = Math.min(1, Math.max(0, value(part, scale) / scale));
      return space.endsWith('-linear') ? c : c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    light = luminance <= 0.008856 ? luminance * 9.033 : 1.16 * Math.cbrt(luminance) - 0.16;
  }
  return Number.isFinite(light) && Number.isFinite(alpha) ? { light, alpha } : undefined;
}

/** A block of the page: its size on the page, its own background colour, the blocks in it. */
export interface Block {
  area: number;
  background: string;
  blocks: Block[];
}

export interface PageColors {
  html: string;
  body: string;
  /** Whether the page says it knows dark colours (color-scheme), which Chromium then paints behind it. */
  hasDark: boolean;
  /** The page as a whole, with the blocks that make up most of it. */
  page: Block;
}

const DARK = 0.45;
/** Whether a background is dark; undefined when it lets what's behind show through. */
function backgroundIsDark(color: string) {
  const shade = lightness(color);
  return shade && shade.alpha >= 0.6 ? shade.light < DARK : undefined;
}

/** How much of a block is dark, given what is behind it. */
function darkShare({ area, background, blocks }: Block, behind: boolean): number {
  const dark = backgroundIsDark(background) ?? behind;
  if (area <= 0) return Number(dark);
  // Blocks that overlap or stick out never count for more than the block they're in.
  const covered = Math.max(area, blocks.reduce((sum, block) => sum + block.area, 0));
  const own = Math.max(0, area - blocks.reduce((sum, block) => sum + block.area, 0));
  return blocks.reduce((sum, block) => sum + darkShare(block, dark) * block.area, own * Number(dark)) / covered;
}

/** Whether most of the page is dark as it is. */
export function isDark({ html, body, hasDark, page }: PageColors) {
  // Without a background of its own the page is as Chromium paints it: white, or dark where it can be.
  const canvas = backgroundIsDark(html) ?? backgroundIsDark(body) ?? hasDark;
  return darkShare(page, canvas) > 0.5;
}

// ---- what Chromium's dark colours don't suit ------------------------------------------

/** Red, green, blue and alpha, 0 to 255. */
export type Pixel = Iterable<number> & ArrayLike<number>;

/** The brightness Chromium compares (DarkModeColorClassifier): above 205 a background turns dark, below 150 a text turns light. */
const brightness = ([r, g, b]: Pixel) => Math.floor((r * 299 + g * 587 + b * 114) / 1000);

/** Whether Chromium turns a text of this colour light. */
export const turnsLight = (color: Pixel) => color[3] > 100 && brightness(color) < 150;

const spreadOf = ([r, g, b]: Pixel) => Math.max(r, g, b) - Math.min(r, g, b);

/**
 * What to do with a block whose dark text would turn light over a background that stays, being
 * too light for that: black on orange is to `keep` as it is, on a mid grey to `shade`.
 */
export function outOfStep(background: Pixel, text: Pixel): 'keep' | 'shade' | undefined {
  if (background[3] < 150 || brightness(background) < 128 || brightness(background) > 205 || !turnsLight(text)) return undefined;
  return spreadOf(background) >= 60 ? 'keep' : 'shade';
}

/**
 * How a picture goes on a dark page: `ink` is dark lines on nothing (a logo, a formula) and
 * `paper` a drawing on white, which are both inverted; `mixed` has dark lines on nothing and
 * colours of its own, so it gets something light behind it. Anything else stays as it is.
 */
export type PictureKind = 'ink' | 'paper' | 'mixed';

/** Pictures are looked at this many pixels wide and high. */
export const PICTURE_SIZE = 64;

/** Too dark to be seen on a dark page: greys and dim colours, and navy whatever its hue. */
const isLost = (color: Pixel) => brightness(color) < (spreadOf(color) >= 90 ? 45 : 105);

/** What a drawing on nothing is, from how much of it is lost on a dark page and how much is light. */
const drawnOnNothing = (lost: number, light: number): PictureKind | undefined => (light >= 0.1 ? undefined : lost >= 0.6 ? 'ink' : lost >= 0.15 ? 'mixed' : undefined);

/** Tells a drawing made of shapes (an inline SVG) by the colours of its shapes and their share of it. A light one over most of it is its paper. */
export function drawingKind(shapes: { color: Pixel; share: number }[]): PictureKind | undefined {
  const isLight = (color: Pixel) => Math.min(color[0], color[1], color[2]) >= 236;
  const drawn = shapes.filter(({ color }) => color[3] > 128);
  if (drawn.some(({ color, share }) => isLight(color) && share > 0.6)) return 'paper';
  const sum = (test: (color: Pixel) => boolean) => drawn.reduce((total, { color, share }) => total + (test(color) ? share : 0), 0);
  const all = sum(() => true);
  return all ? drawnOnNothing(sum(isLost) / all, sum(isLight) / all) : undefined;
}

/** Whether a picture covers what is behind it. */
export const isOpaque = (pixels: ArrayLike<number>) => {
  let solid = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 128) solid++;
  return solid * 4 >= pixels.length * 0.9;
};

/** Tells it from the picture's pixels (RGBA, PICTURE_SIZE each way). `sheet`: a canvas that fills the window, white even with nothing on it yet. */
export function pictureKind(pixels: ArrayLike<number>, sheet = false): PictureKind | undefined {
  const size = PICTURE_SIZE;
  const count = size * size;
  const at = (i: number) => [pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2], pixels[i * 4 + 3]];
  const colors = new Set<number>();
  let [solid, lost, grey, colored, vivid, white, edges, soft, pairs] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    const pixel = at(i);
    const [r, g, b, a] = pixel;
    const x = i % size;
    const clear = a <= 128;
    const spread = spreadOf(pixel);
    const paper = !clear && Math.min(r, g, b) >= 236;
    if ((clear || paper) && (i < size || i >= count - size || x === 0 || x === size - 1)) edges++;
    if (clear) continue;
    solid++;
    if (paper) white++;
    else colors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    if (isLost(pixel)) lost++;
    if (spread >= 90) vivid++;
    if (spread >= 24) colored++;
    if (spread < 40 && brightness(pixel) < 210) grey++;
    // A photo shades from one pixel to the next; a drawing is flat, or jumps.
    const next = x < size - 1 ? at(i + 1) : undefined;
    if (!next || next[3] <= 128) continue;
    pairs++;
    const step = Math.max(Math.abs(r - next[0]), Math.abs(g - next[1]), Math.abs(b - next[2]));
    if (step >= 2 && step <= 24) soft++;
  }
  if (!solid) return undefined;
  if (sheet) return white / solid > 0.5 ? 'paper' : undefined;
  if (solid / count < 0.9 && white / solid < 0.1) return drawnOnNothing(lost / solid, white / solid);
  // White alone on nothing is a light logo, made for a dark page.
  if (solid / count < 0.9 && white / solid > 0.98) return undefined;
  const drawn = colors.size <= 40 || soft / pairs < 0.15;
  // Plain colours on white with no lines are a flag.
  const flag = vivid / solid >= 0.1 && grey / solid < 0.05;
  // In black and white, what is drawn may well reach the edges.
  const edged = !colored && white / solid >= 0.65 ? 0.5 : 0.9;
  return drawn && !flag && white / solid >= 0.5 && edges / (4 * size - 4) >= edged ? 'paper' : undefined;
}
