/**
 * What a page says of itself before it is put to sleep (lib/tabSleep.ts has the rule), and
 * where it was scrolled, to go back there when it loads again.
 */
import type { TabInfo } from '../shared/types';
import type { PageUse } from './lib/tabSleep';
import { hold, release, send } from './features/debuggee';
import { incognito } from './incognito';

/** A page that doesn’t answer (it hangs, or it’s a crashed tab) is left alone. A hidden one can take seconds on a busy Mac. */
const ANSWER_MS = 10_000;
/** Each question holds the page by a name of its own: one ending doesn't cut another off. */
let asks = 0;

const answer = <T>(asked: Promise<T>): Promise<T | undefined> =>
  Promise.race([asked.catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ANSWER_MS))]);

/** Runs in each of the page's frames, in the world of features/typedFields.ts. */
function useInPage() {
  const { flechaTyped, flechaChanged } = globalThis as { flechaTyped?: Set<Element>; flechaChanged?: boolean };
  return {
    playing: [...document.querySelectorAll<HTMLMediaElement>('video, audio')].some((m) => !m.paused && !m.ended),
    pictureInPicture: !!document.pictureInPictureElement || !!(globalThis as { documentPictureInPicture?: { window?: Window } }).documentPictureInPicture?.window,
    unsent: !!flechaChanged || [...(flechaTyped ?? [])].some((el) => el.isConnected && !!((el as HTMLInputElement).value ?? el.textContent ?? '').trim()),
    // Another site's frame that may capture: its page can't be asked from this one.
    lends: [...document.querySelectorAll('iframe')].some((f) => /camera|microphone|display-capture/.test(f.allow) && !f.contentDocument),
    scroll: { url: location.href, x: scrollX, y: scrollY },
  };
}

/** Runs in the page: whether its notifications come from the site's server, page or no page. */
async function pushInPage() {
  for (const registration of (await navigator.serviceWorker?.getRegistrations()) ?? []) if (await registration.pushManager?.getSubscription()) return true;
  return false;
}

/** What captures and calls all are, in the page and in the frames of its own site (the first few: blank ad frames count as its own). */
const EVENT_TARGETS = `(() => {
  const own = [window];
  for (let i = 0; i < window.length && own.length < 4; i++) {
    try { if (/^http/.test(window[i].location.href)) own.push(window[i]); } catch {}
  }
  return own.map((w) => w.EventTarget.prototype);
})()`;
const IS_CAPTURING = `function () {
  const live = (track) => track.readyState === 'live';
  // The prototypes are in the list too, and have nothing to read.
  return this.filter((o) => !Object.hasOwn(o, 'constructor')).some((o) => {
    const type = Object.prototype.toString.call(o).slice(8, -1);
    if (type === 'RTCPeerConnection') return o.connectionState === 'connected';
    if (type.endsWith('MediaStreamTrack')) return live(o);
    // A stream may be held by Web Audio alone.
    const stream = type === 'MediaStream' ? o : type === 'MediaStreamAudioSourceNode' ? o.mediaStream : undefined;
    return !!stream && stream.getTracks().some(live);
  });
}`;

/**
 * Whether the page has the camera or the microphone, or is in a call, right now; undefined if
 * it can't be told. No API says so of a tab, and wrapping getUserMedia in every page would
 * show, and break some. The DevTools protocol finds the objects without the page knowing, but
 * it has the page's process collect its garbage first, so only a page that may well capture is
 * asked: `may`, or one that holds a connection.
 */
async function capturing(chromeId: number, may: boolean): Promise<boolean | undefined> {
  const holder = `sleep-${++asks}`;
  if (!(await hold(chromeId, holder))) return undefined;
  try {
    if (!may) {
      await send(chromeId, 'Performance.enable');
      const counts = await send<{ metrics: Array<{ name: string; value: number }> }>(chromeId, 'Performance.getMetrics');
      if (!counts?.metrics.find((m) => m.name === 'RTCPeerConnections')?.value) return false;
    }
    type Remote = { objectId?: string; value?: unknown };
    const targets = await send<{ result: Remote }>(chromeId, 'Runtime.evaluate', { expression: EVENT_TARGETS });
    if (!targets?.result.objectId) return undefined;
    const listed = await send<{ result: Array<{ name: string; value?: Remote }> }>(chromeId, 'Runtime.getProperties', { objectId: targets.result.objectId, ownProperties: true });
    for (const { name, value } of listed?.result ?? []) {
      if (!/^\d+$/.test(name) || !value?.objectId) continue;
      const found = await send<{ objects: Remote }>(chromeId, 'Runtime.queryObjects', { prototypeObjectId: value.objectId });
      if (!found?.objects.objectId) return undefined;
      const live = await send<{ result: Remote }>(chromeId, 'Runtime.callFunctionOn', { objectId: found.objects.objectId, functionDeclaration: IS_CAPTURING, returnByValue: true });
      if (live?.result.value !== false) return live?.result.value === true || undefined;
    }
    return false;
  } finally {
    await release(chromeId, holder);
  }
}

/**
 * Whether the page would ask before it is left, as editors do with work that isn't saved.
 * Undefined if it can't be told. Discarding a page doesn't ask, and only the DevTools protocol
 * knows who listens.
 */
async function asksToLeave(chromeId: number): Promise<boolean | undefined> {
  const holder = `sleep-${++asks}`;
  if (!(await hold(chromeId, holder))) return undefined;
  try {
    const page = await send<{ result: { objectId?: string } }>(chromeId, 'Runtime.evaluate', { expression: 'window' });
    if (!page?.result.objectId) return undefined;
    const found = await send<{ listeners: Array<{ type: string }> }>(chromeId, 'DOMDebugger.getEventListeners', { objectId: page.result.objectId });
    return found?.listeners.some((l) => l.type === 'beforeunload');
  } finally {
    await release(chromeId, holder);
  }
}

export async function pageUse(chromeId: number, url: string): Promise<(PageUse & { scroll?: TabInfo['scroll'] }) | undefined> {
  const target = { tabId: chromeId };
  const asked = await answer(chrome.scripting.executeScript({ target: { ...target, allFrames: true }, func: useInPage, injectImmediately: true }));
  const frames = (asked ?? []).flatMap((f) => (f.result ? [{ ...f.result, main: f.frameId === 0 }] : []));
  if (!frames.length) return undefined;
  const allowed = async (name: 'camera' | 'microphone' | 'notifications') =>
    (await chrome.contentSettings[name].get({ primaryUrl: url, incognito }).catch(() => undefined))?.setting === 'allow';
  const [camera, microphone, notifications] = await Promise.all([allowed('camera'), allowed('microphone'), allowed('notifications')]);
  const pushed = async () => (await answer(chrome.scripting.executeScript({ target, func: pushInPage, injectImmediately: true })))?.[0]?.result;
  // No need to ask of a page that stays awake anyway.
  const may = camera || microphone;
  const busy = frames.some((f) => f.playing || f.pictureInPicture || f.unsent);
  const captures = busy ? false : await answer(capturing(chromeId, may));
  const asksFirst = busy || captures ? false : await answer(asksToLeave(chromeId));
  const scroll = frames.find((f) => f.main)?.scroll;
  return {
    playing: frames.some((f) => f.playing),
    pictureInPicture: frames.some((f) => f.pictureInPicture),
    unsent: frames.some((f) => f.unsent),
    // Where it can't be told, a site that may is taken to be.
    capturing: captures || (may && (captures === undefined || frames.some((f) => f.lends))),
    asksToLeave: asksFirst !== false,
    notifies: notifications && !(await pushed()),
    scroll: scroll && (scroll.x || scroll.y) ? scroll : undefined,
  };
}

/** Where a page is scrolled, if it answers and isn't at its top. */
export async function pageScroll(chromeId: number): Promise<TabInfo['scroll']> {
  const func = () => ({ url: location.href, x: scrollX, y: scrollY });
  const scroll = (await answer(chrome.scripting.executeScript({ target: { tabId: chromeId }, func, injectImmediately: true })))?.[0]?.result;
  return scroll && (scroll.x || scroll.y) ? scroll : undefined;
}

/** Runs in the page: scrolls it as soon as it is long enough, unless Chromium, the page or you moved it first. */
function scrollInPage(x: number, y: number) {
  let at = 0;
  let tries = 100;
  const moved = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const stop = () => {
    clearInterval(timer);
    for (const type of moved) removeEventListener(type, stop, true);
  };
  const step = () => {
    if (scrollY !== at || !tries--) return stop();
    scrollTo({ left: x, top: y, behavior: 'instant' });
    at = scrollY;
    if (Math.abs(at - y) < 2) stop();
  };
  const timer = setInterval(step, 100);
  for (const type of moved) addEventListener(type, stop, { capture: true, passive: true });
  step();
}

/** Puts a page back where it was scrolled before its tab slept. */
export const scrollPage = (chromeId: number, { x, y }: { x: number; y: number }) =>
  chrome.scripting.executeScript({ target: { tabId: chromeId }, func: scrollInPage, args: [x, y], injectImmediately: true }).then(
    () => undefined,
    () => undefined,
  );
