/**
 * Opens the AI window (ai.html) on the page in front: summarize it, explain it, translate it
 * or ask about it, with a model running on this computer through Ollama. The window reads the page
 * and talks to the model itself (aiPage.ts). It also compares several tabs (aiCompare.ts).
 */
import { AI_TASKS, type AiTask } from '../lib/localAi';

export const AI_PAGE = 'ai.html';

/** What the AI window reads. */
export interface AiTarget {
  /** A Chromium tab… */
  tab?: number;
  /** …or the Peek of this window: a page that isn't a tab. */
  peek?: number;
  /** The frame of the text picked in the right-click menu (aiMenu.ts), which is then what's read, however short. */
  frame?: number;
  /** All of the page, whatever is selected on it. */
  whole?: boolean;
}

export async function openAi(task: AiTask, target: AiTarget) {
  const read = Object.entries(target).flatMap(([key, value]) => (value === undefined ? [] : [[key, String(value)]]));
  await openWindow({ do: AI_TASKS.includes(task) ? task : 'summarize', ...Object.fromEntries(read) }, 440);
}

/** The same window on several tabs, which it compares: wider, for a column each. */
export const compareTabs = (chromeTabIds: number[]) => openWindow({ tabs: chromeTabIds.join(',') }, 160 + 230 * chromeTabIds.length);

async function openWindow(asked: Record<string, string>, width: number) {
  const base = chrome.runtime.getURL(AI_PAGE);
  // The time makes each request a new address, so asking the same thing of the same page works twice.
  const url = `${base}#${new URLSearchParams({ ...asked, at: String(Date.now()) })}`;
  const open = (await chrome.tabs.query({})).find((t) => t.url?.startsWith(base));
  if (open?.id !== undefined) {
    await chrome.tabs.update(open.id, { url, active: true });
    const now = await chrome.windows.get(open.windowId);
    // Room for the table, growing to the left; a window that's wide already stays as it is.
    const more = Math.max(0, width - (now.width ?? width));
    await chrome.windows.update(open.windowId, { focused: true, ...(more ? { width, left: Math.max(0, (now.left ?? 0) - more) } : {}) });
    return;
  }
  // Beside the page rather than over it: at the right edge of Flecha's window.
  const main = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
  const size = { width: Math.min(width, main?.width ?? width), height: 640 };
  const at =
    main?.left !== undefined && main.width !== undefined && main.top !== undefined
      ? { left: Math.round(main.left + main.width - size.width - 24), top: Math.round(main.top + 72) }
      : {};
  await chrome.windows.create({ url, type: 'popup', focused: true, ...size, ...at });
}
