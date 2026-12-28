/**
 * Content script, on every page and frame while Settings' "Refuse cookie banners" is on
 * (refuseCookies.ts registers it): finds the page's cookie banner and clicks its refusal, once,
 * or again when the page wasn't ready for it.
 * The rules are in lib/cookieBanner.ts. It looks for a short while after the page loads, for
 * banners that come late, and then stops, so an open page costs nothing.
 */
import { findBanner, findPanelFrame, nextInPanel, type Page, type Platform } from '../lib/cookieBanner';

/** How long a page is watched for a banner, and how often at most it is searched. */
const WATCH_MS = 20_000;
const SEARCH_EVERY_MS = 300;
/** Between finding a button and clicking it, for the page to have wired it up. */
const SETTLE_MS = 400;
/** A site's own banner is in the page before its scripts are: a refusal sent too soon goes nowhere. */
const OWN_SETTLE_MS = 1500;
/** How long a platform's choices get to open. */
const PANEL_MS = 10_000;
/** More choices than this to switch off one by one: not a panel the rules understand. */
const MOST_CHOICES = 40;

const inFrame = window !== window.top;

const page: Page = {
  document,
  whole: inFrame || /^consent\./.test(location.hostname),
  visible(el) {
    const { width, height } = el.getBoundingClientRect();
    return width > 1 && height > 1 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  },
  overlay(el) {
    const role = el.getAttribute('role');
    if (el.tagName === 'DIALOG' || role === 'dialog' || role === 'alertdialog' || el.getAttribute('aria-modal') === 'true') return true;
    const { position } = getComputedStyle(el);
    return position === 'fixed' || position === 'sticky';
  },
  // Closed ones too; it throws on anything but an HTML element.
  shadowRoot: (el) => (el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null),
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let done = false;
let stopWatching: (() => void) | undefined;

function finish() {
  done = true;
  stopWatching?.();
  removeEventListener('click', yours, true);
}

/** You are answering it yourself, or opening the cookie settings: from then on it's yours. */
function yours(e: MouseEvent) {
  if (!e.isTrusted) return;
  for (const el of e.composedPath().slice(0, 6)) {
    if (!(el instanceof Element) || el === document.body) break;
    const words = `${el.id} ${el.getAttribute('class') ?? ''} ${el.getAttribute('href') ?? ''} ${(el.textContent ?? '').slice(0, 200)}`;
    if (/cookie|consent|privacy|confidential|datenschutz|privacidad|gdpr|rgpd/i.test(words)) return finish();
  }
}

/** Asks the background, which knows the sites you left out and the page this frame is in. */
const allowed = (step: 'banner' | 'panel') => chrome.runtime.sendMessage({ flecha: 'cookie-banner', step }).then((answer) => answer === true, () => false);

/** How long the banner gets to go after a click. Still there, it wasn't ready: again, twice at most. */
const GONE_MS = [1500, 3000];
async function refuse(button: HTMLElement) {
  for (const ms of GONE_MS) {
    button.click();
    await wait(ms);
    if (findBanner(page)?.button !== button) return;
  }
  button.click();
}

/** Refuses in a platform's choices, once they open: "reject all", or everything off and saved. */
async function refuseInPanel(platform: Platform) {
  const clicked = new Set<HTMLElement>();
  let settled = false;
  for (const end = performance.now() + PANEL_MS; performance.now() < end; ) {
    const next = nextInPanel(page, platform);
    if (!next || !settled) {
      settled = !!next;
      await wait(next ? SETTLE_MS : 150);
      continue;
    }
    // A choice that stays on when clicked: it can't be saved as a refusal.
    if (!next.last && (clicked.has(next.button) || clicked.size >= MOST_CHOICES)) return;
    next.button.click();
    if (next.last) {
      // Some platforms' "reject all" only switches everything off: save, if the choices still show.
      await wait(SETTLE_MS * 2);
      const save = nextInPanel(page, platform, true);
      if (save?.last && save.button !== next.button) save.button.click();
      return;
    }
    clicked.add(next.button);
    await wait(30);
  }
}

let busy = false;
async function search() {
  if (done || busy) return;
  busy = true;
  try {
    const frame = findPanelFrame(page);
    if (frame) {
      // Choices in a frame of their own are answered only as the banner's second step: opened
      // from a link in the page, they are yours.
      finish();
      if (await allowed('panel')) await refuseInPanel(frame);
      return;
    }
    const first = findBanner(page);
    if (!first) return;
    for (const end = performance.now() + 4000; document.readyState !== 'complete' && performance.now() < end; ) await wait(100);
    await wait(first.platform ? SETTLE_MS : OWN_SETTLE_MS);
    const found = findBanner(page);
    if (done) return;
    // Drawn again meanwhile, perhaps: what changed while this waited went unseen.
    if (!found) return void setTimeout(search, SEARCH_EVERY_MS);
    finish();
    if (!(await allowed('banner'))) return;
    if (found.step === 'refuse') return void (await refuse(found.button));
    found.button.click();
    if (found.platform) await refuseInPanel(found.platform);
  } finally {
    busy = false;
  }
}

function watch() {
  stopWatching?.();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => (timer ??= setTimeout(() => ((timer = undefined), void search()), SEARCH_EVERY_MS));
  const observer = new MutationObserver(soon);
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
  const end = setTimeout(() => stopWatching?.(), WATCH_MS);
  stopWatching = () => {
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(end);
    stopWatching = undefined;
  };
  void search();
}

addEventListener('click', yours, true);
watch();
// A tab opened in the background may only draw its banner once you go to it.
if (document.hidden) {
  document.addEventListener('visibilitychange', () => !done && watch(), { once: true });
}
