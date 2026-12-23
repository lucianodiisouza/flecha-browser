/** Dark Mode: which sites get it, and telling whether a page is dark already. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PICTURE_SIZE, drawingKind, isOpaque, darkFor, darkMatches, darkSiteOf, isDark, lightness, pictureKind, outOfStep, type Block } from '../lib/darkMode.ts';
import { Store } from '../../shared/store.ts';

const NONE = 'rgba(0, 0, 0, 0)';
const WHITE = 'rgb(255, 255, 255)';
const INK = 'rgb(18, 18, 18)';
const block = (area: number, background = NONE, ...blocks: Block[]): Block => ({ area, background, blocks });
const page = (colors: { html?: string; body?: string; hasDark?: boolean }, ...blocks: Block[]) =>
  isDark({ html: NONE, body: NONE, hasDark: false, ...colors, page: block(100, NONE, ...blocks) });

test('the site’s own choice wins over the one for every site', () => {
  const url = 'https://www.example.com/a';
  assert.equal(darkFor({}, url), false);
  assert.equal(darkFor({ darkPages: true }, url), true);
  assert.equal(darkFor({ darkPages: true, darkSites: { 'example.com': false } }, url), false);
  assert.equal(darkFor({ darkSites: { 'example.com': true } }, url), true);
  // Another host is another site.
  assert.equal(darkFor({ darkSites: { 'example.com': true } }, 'https://docs.example.com/'), false);
  for (const other of [undefined, 'chrome://settings', 'about:blank', 'file:///a.html']) assert.equal(darkFor({ darkPages: true }, other), false);
  assert.equal(darkSiteOf('http://localhost:5173/x'), 'localhost');
});

test('Chromium runs it on those pages only', () => {
  assert.equal(darkMatches({}), undefined);
  assert.equal(darkMatches({ darkSites: { 'a.com': false } }), undefined);
  assert.deepEqual(darkMatches({ darkSites: { 'a.com': true, localhost: true, '127.0.0.1': true } }), {
    matches: ['*://127.0.0.1/*', '*://a.com/*', '*://www.a.com/*', '*://localhost/*'],
    excludeMatches: [],
  });
  assert.deepEqual(darkMatches({ darkPages: true, darkSites: { 'a.com': false, 'b.com': true } }), {
    matches: ['http://*/*', 'https://*/*'],
    excludeMatches: ['*://a.com/*', '*://www.a.com/*'],
  });
});

test('a choice that matches the one for every site isn’t kept', () => {
  const store = new Store({ load: () => undefined, save: () => undefined } as never);
  store.setDarkSite('a.com', true);
  assert.deepEqual(store.state.darkSites, { 'a.com': true });
  store.setDarkSite('a.com', false);
  assert.deepEqual(store.state.darkSites, {});
  store.setPreferences({ darkPages: true });
  store.setDarkSite('a.com', false);
  assert.deepEqual(store.state.darkSites, { 'a.com': false });
});

test('reads every notation a computed colour comes in', () => {
  const light = (color: string) => Math.round((lightness(color)?.light ?? NaN) * 100);
  assert.equal(light(WHITE), 100);
  assert.equal(light('rgb(0, 0, 0)'), 0);
  assert.equal(light('rgb(119, 119, 119)'), 50);
  assert.equal(light('color(srgb 1 1 1)'), 100);
  assert.equal(light('color(srgb 0.0667 0.0667 0.0667 / 0.5)'), 5);
  assert.equal(light('color(display-p3 0 0 0)'), 0);
  assert.equal(light('oklch(0.21 0.034 264.665)'), 21);
  assert.equal(light('oklab(0.98 0 0)'), 98);
  assert.equal(light('lab(12.5 0 none)'), 13);
  assert.equal(lightness('rgba(0, 0, 0, 0.25)')?.alpha, 0.25);
  assert.equal(lightness('oklch(0.2 0 0 / 0.4)')?.alpha, 0.4);
  assert.equal(lightness('red'), undefined);
  assert.equal(lightness(''), undefined);
});

test('a page’s own background decides', () => {
  assert.equal(page({ body: WHITE }), false);
  assert.equal(page({ body: INK }), true);
  assert.equal(page({ html: INK, body: NONE }), true);
  assert.equal(page({ body: 'oklch(0.145 0 0)' }), true);
  // The html element's covers the canvas, whatever the body's.
  assert.equal(page({ html: WHITE, body: INK }), false);
});

test('without one, it is dark if it says it has dark colours', () => {
  assert.equal(page({}), false);
  // color-scheme: light dark, and nothing else.
  assert.equal(page({ hasDark: true }), true);
  assert.equal(page({ hasDark: true, body: WHITE }), false);
});

test('an app that paints a block over a white body counts as dark', () => {
  assert.equal(page({ body: WHITE }, block(100, NONE, block(100, INK))), true);
  // A sidebar and a main column, neither most of the page.
  assert.equal(page({ body: WHITE }, block(100, NONE, block(25, 'rgb(30, 30, 30)'), block(75, INK))), true);
});

test('a dark header, hero or sidebar doesn’t make a light page dark, nor the reverse', () => {
  assert.equal(page({ body: WHITE }, block(8, INK), block(20, INK)), false);
  assert.equal(page({ body: INK }, block(30, WHITE)), true);
  assert.equal(page({ body: INK }, block(90, WHITE)), false);
});

test('a see-through layer over the page doesn’t change what it is', () => {
  assert.equal(page({ body: WHITE }, block(100, WHITE), block(100, 'rgba(0, 0, 0, 0.5)')), false);
});

test('blocks bigger than what they’re in don’t count twice', () => {
  assert.equal(page({ body: WHITE }, block(100, WHITE, block(300, INK))), true);
  assert.equal(page({ body: WHITE }, block(60, INK), block(300, WHITE)), false);
});

const [ORANGE, GREY, RED, BLACK_PIXEL] = [[255, 153, 0, 255], [170, 170, 170, 255], [235, 0, 0, 255], [0, 0, 0, 255]];

test('dark text on what stays light is told from what Chromium handles', () => {
  assert.equal(outOfStep(ORANGE, BLACK_PIXEL), 'keep');
  assert.equal(outOfStep(GREY, BLACK_PIXEL), 'shade');
  // Chromium rounds 205.3 down, so this yellow stays.
  assert.equal(outOfStep([255, 216, 20, 255], BLACK_PIXEL), 'keep');
  // Its text is light already, and stays.
  assert.equal(outOfStep(ORANGE, [255, 255, 255, 255]), undefined);
  // Turns dark, is dark enough, or isn't there.
  assert.equal(outOfStep([255, 255, 255, 255], BLACK_PIXEL), undefined);
  assert.equal(outOfStep(RED, BLACK_PIXEL), undefined);
  assert.equal(outOfStep([170, 170, 170, 40], BLACK_PIXEL), undefined);
});

/** A picture of PICTURE_SIZE, from a function that gives each pixel. */
const picture = (pixel: (x: number, y: number) => number[]) => Array.from({ length: PICTURE_SIZE ** 2 }, (_, i) => pixel(i % PICTURE_SIZE, Math.floor(i / PICTURE_SIZE))).flat();
const CLEAR = [0, 0, 0, 0];
const PAPER = [255, 255, 255, 255];
const LINE = [40, 40, 40, 255];

test('a logo or a formula drawn dark on nothing is ink', () => {
  assert.equal(pictureKind(picture((x, y) => (x % 8 < 3 && y > 20 && y < 40 ? LINE : CLEAR))), 'ink');
  // Light on nothing is fine on a dark page.
  assert.equal(pictureKind(picture((x) => (x % 8 < 3 ? PAPER : CLEAR))), undefined);
  assert.equal(pictureKind(picture(() => CLEAR)), undefined);
});

test('a logo with colours of its own keeps them', () => {
  assert.equal(pictureKind(picture((x, y) => (y < 20 || y > 40 ? CLEAR : x < 24 ? LINE : x > 32 ? RED : CLEAR))), 'mixed');
  assert.equal(pictureKind(picture((x, y) => (y < 20 || y > 40 ? CLEAR : RED))), undefined);
});

test('a drawing on white is paper; a flag and a photo aren’t', () => {
  assert.equal(pictureKind(picture((x, y) => (x === 10 || y === 50 ? LINE : PAPER))), 'paper');
  // Japan's.
  assert.equal(pictureKind(picture((x, y) => (Math.hypot(x - 32, y - 32) < 18 ? [188, 0, 45, 255] : PAPER))), undefined);
  // A thing photographed on white: shaded.
  assert.equal(pictureKind(picture((x, y) => (Math.hypot(x - 32, y - 32) < 22 ? [60 + x * 3, 50 + y * 3, 90 + x + y, 255] : PAPER))), undefined);
  assert.equal(pictureKind(picture((x, y) => [x * 4, y * 4, 128, 255])), undefined);
});

test('navy is as lost on a dark page as black, a brighter blue isn’t', () => {
  const logo = (color: number[]) => pictureKind(picture((x, y) => (x % 8 < 3 && y > 20 && y < 40 ? color : CLEAR)));
  assert.equal(logo([25, 0, 100, 255]), 'ink');
  assert.equal(logo([31, 112, 193, 255]), undefined);
});

test('a drawing made of shapes is told by their colours', () => {
  const NAVY = [5, 41, 98, 255];
  assert.equal(drawingKind([{ color: NAVY, share: 0.2 }]), 'ink');
  assert.equal(drawingKind([{ color: LINE, share: 0.02 }, { color: RED, share: 0.08 }]), 'mixed');
  assert.equal(drawingKind([{ color: RED, share: 0.5 }]), undefined);
  // A white backdrop, then what is drawn on it.
  assert.equal(drawingKind([{ color: PAPER, share: 1 }, { color: LINE, share: 0.3 }]), 'paper');
  // White letters on a dark block are fine as they are.
  assert.equal(drawingKind([{ color: LINE, share: 0.9 }, { color: PAPER, share: 0.3 }]), undefined);
  assert.equal(drawingKind([{ color: CLEAR, share: 1 }]), undefined);
  assert.equal(drawingKind([]), undefined);
});

test('a photo covers what is behind it, a formula doesn’t', () => {
  assert.equal(isOpaque(picture(() => RED)), true);
  assert.equal(isOpaque(picture((x) => (x % 8 < 3 ? LINE : CLEAR))), false);
});

test('a canvas that fills the window counts as paper while it is empty', () => {
  assert.equal(pictureKind(picture(() => PAPER), true), 'paper');
  assert.equal(pictureKind(picture(() => LINE), true), undefined);
});
