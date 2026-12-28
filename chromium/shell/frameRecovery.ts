/**
 * Brings a window's frame page (the sidebar, the command bar) back when its process is gone: it
 * crashed, or something on the computer stopped it. Chromium offers to reload a tab whose process
 * died, but not a page that isn't a tab: the window kept an empty sidebar, with no way to open a
 * tab or go to an address, until Flecha was restarted.
 *
 * The background often goes at the same moment, so this looks when it starts, when a frame
 * page's port closes, and on an alarm: that starts a background that is gone.
 */
import { connectedWindows, onConnect, onDisconnect } from './hub';
import { silentFramePages, type FramePage } from './lib/framePages';

const ALARM = 'flecha-frame-pages';
/** A page that is fine has connected again by then, and a window being closed is gone. */
const SETTLE_MS = 1_500;
/** For a page that says nothing at all: it is busy, not gone. */
const ANSWER_MS = 4_000;
/** One that dies again as soon as it is back waits for the alarm. */
const AGAIN_MS = 20_000;

const revived = new Map<number, number>();
let looking: Promise<void> | undefined;

/** Whether the page's process is gone. The browser says so itself, as soon as it is asked. */
function isGone(debuggee: chrome.debugger.Debuggee) {
  return new Promise<boolean>((resolve) => {
    const answer = (gone: boolean) => {
      clearTimeout(timer);
      chrome.debugger.onEvent.removeListener(onEvent);
      resolve(gone);
    };
    const onEvent = (source: chrome.debugger.Debuggee, method: string) => {
      if (source.targetId === debuggee.targetId && method === 'Inspector.targetCrashed') answer(true);
    };
    const timer = setTimeout(answer, ANSWER_MS, false);
    chrome.debugger.onEvent.addListener(onEvent);
    // Only a page that is there replies.
    chrome.debugger.sendCommand(debuggee, 'Inspector.enable').then(() => answer(false), () => answer(false));
  });
}

async function revive({ targetId, windowId }: FramePage) {
  if (Date.now() - (revived.get(windowId) ?? 0) < AGAIN_MS) return;
  const debuggee = { targetId };
  await chrome.debugger.attach(debuggee, '1.3');
  try {
    if (!(await isGone(debuggee))) return;
    revived.set(windowId, Date.now());
    console.warn(`Flecha shell: the sidebar of window ${windowId} was gone, reloading it`);
    await chrome.debugger.sendCommand(debuggee, 'Page.reload');
  } finally {
    await chrome.debugger.detach(debuggee).catch(() => undefined);
  }
}

async function look() {
  const [targets, windows] = await Promise.all([chrome.debugger.getTargets(), chrome.windows.getAll()]);
  // Nothing to look after until a window opens again.
  if (!windows.length) return void chrome.alarms.clear(ALARM);
  const silent = silentFramePages(targets, location.origin, new Set(windows.map((w) => w.id!)), connectedWindows());
  // The window may close, or Developer Tools may have hold of its page.
  await Promise.all(silent.map((page) => revive(page).catch((err) => console.warn('Flecha shell: could not look at a sidebar', err))));
}

const lookSoon = () => void setTimeout(() => (looking ??= look().finally(() => (looking = undefined))), SETTLE_MS);

/** Called as the background starts, in its first turn: the alarm may be what started it. */
export function watchFramePages() {
  chrome.alarms.onAlarm.addListener((alarm) => alarm.name === ALARM && lookSoon());
  onConnect((page) => {
    if (page.windowId === undefined) return;
    void chrome.alarms.get(ALARM).then((alarm) => void (alarm ?? chrome.alarms.create(ALARM, { periodInMinutes: 0.5 })));
  });
  onDisconnect((page) => page.windowId !== undefined && lookSoon());
  lookSoon();
}
