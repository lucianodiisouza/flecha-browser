/**
 * Opens the AI window (ai.html) on the page in front: summarize it, explain it, translate it
 * or ask about it, with a model running on this computer through Ollama. The window reads the page
 * and talks to the model itself (aiPage.ts).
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
  const base = chrome.runtime.getURL(AI_PAGE);
  // The time makes each request a new address, so asking the same thing of the same page works twice.
  const hash = new URLSearchParams({ do: AI_TASKS.includes(task) ? task : 'summarize', at: String(Date.now()) });
  for (const [key, value] of Object.entries(target)) if (value !== undefined) hash.set(key, String(value));
  const url = `${base}#${hash}`;
  const open = (await chrome.tabs.query({})).find((t) => t.url?.startsWith(base));
  if (open?.id !== undefined) {
    await chrome.tabs.update(open.id, { url, active: true });
    await chrome.windows.update(open.windowId, { focused: true });
    return;
  }
  // Beside the page rather than over it: at the right edge of Flecha's window.
  const main = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
  const size = { width: 440, height: 640 };
  const at =
    main?.left !== undefined && main.width !== undefined && main.top !== undefined
      ? { left: Math.round(main.left + main.width - size.width - 24), top: Math.round(main.top + 72) }
      : {};
  await chrome.windows.create({ url, type: 'popup', focused: true, ...size, ...at });
}
