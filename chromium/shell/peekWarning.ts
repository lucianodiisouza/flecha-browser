/**
 * Sites without https in a Peek. Chromium asks before it opens one: it puts an empty page in
 * the site's place and a dialog over it, but it only has that dialog for tabs. A Peek isn't
 * a tab, so it stayed blank without a word. Such a page goes on in a tab, where Chromium asks.
 */
import { callAs, run } from './hub';
import { mayBeWarned } from './lib/plainHttp';

/** What a Peek has in it, asked of the page: the browser only tells its address. */
const LOOK = `(async () => {
  if (location.protocol === 'about:') return 'nothing yet';
  if (location.protocol !== 'chrome-error:') return 'page';
  if (document.readyState !== 'complete') await new Promise((done) => addEventListener('load', done));
  return document.body?.childNodes.length ? 'page' : 'empty page';
})()`;

async function look(url: string): Promise<string | undefined> {
  // A Peek's page is reached as a DevTools target: chrome.scripting takes tabs only.
  const target = (await chrome.debugger.getTargets()).find((t) => t.type === 'page' && t.tabId === undefined && t.url === url);
  if (!target) return undefined;
  const debuggee = { targetId: target.id };
  await chrome.debugger.attach(debuggee, '1.3');
  try {
    const answer = (await chrome.debugger.sendCommand(debuggee, 'Runtime.evaluate', { expression: LOOK, awaitPromise: true, returnByValue: true })) as { result?: { value?: string } };
    return answer.result?.value;
  } finally {
    await chrome.debugger.detach(debuggee).catch(() => undefined);
  }
}

/** The address in each window's Peek, and the last one seen to be a real page. */
const current = new Map<number, string>();
const fine = new Map<number, string>();
let looking: Promise<unknown> = Promise.resolve();

export function onPeekPage(windowId: number, url: string | undefined) {
  if (url) current.set(windowId, url);
  else for (const known of [current, fine]) known.delete(windowId);
  if (!url || !mayBeWarned(url)) return;
  // One at a time: a page can't be attached to twice.
  looking = looking
    .then(async () => {
      if (current.get(windowId) !== url || fine.get(windowId) === url) return;
      const seen = await look(url);
      if (seen === 'page') fine.set(windowId, url);
      if (seen !== 'empty page' || current.get(windowId) !== url) return;
      current.delete(windowId);
      await chrome.flechaPrivate.closePeek(windowId);
      callAs({ windowId }, () => run('newTab', url));
    })
    // The Peek closed or went elsewhere meanwhile.
    .catch(() => undefined);
}
