/**
 * Opens the writing window (writing.html) on the text field the cursor is in: correct it, shorten
 * it, change its tone or translate it with a model on this computer. The window reads the field,
 * talks to the model and puts the text back itself (writingPage.ts).
 */
import { WRITING_TASKS, type WritingTask } from '../lib/writing';

export async function openWriting(task: WritingTask, chromeTabId: number | undefined) {
  const base = chrome.runtime.getURL('writing.html');
  // The time makes each request a new address, so asking the same thing of the same tab works twice.
  const hash = new URLSearchParams({ do: WRITING_TASKS.includes(task) ? task : 'fix', tab: String(chromeTabId ?? ''), at: String(Date.now()) });
  const url = `${base}#${hash}`;
  const open = (await chrome.tabs.query({})).find((t) => t.url?.startsWith(base));
  if (open?.id !== undefined) {
    await chrome.tabs.update(open.id, { url, active: true });
    await chrome.windows.update(open.windowId, { focused: true });
    return;
  }
  const main = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
  const size = { width: 680, height: 460 };
  const at =
    main?.left !== undefined && main.width !== undefined && main.top !== undefined
      ? { left: Math.round(main.left + main.width - size.width - 24), top: Math.round(main.top + 72) }
      : {};
  await chrome.windows.create({ url, type: 'popup', focused: true, ...size, ...at });
}
