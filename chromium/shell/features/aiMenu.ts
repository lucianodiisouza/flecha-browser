/**
 * AI in the page's own right-click menu: "Summarize with AI" on the page, and a
 * "AI" submenu on selected text. Chromium puts an extension's items (chrome.contextMenus)
 * in that menu itself, so this needs no patch.
 */
import type { AiTask } from '../lib/localAi';
import { openAi } from './localAi';

type Item = chrome.contextMenus.CreateProperties & { id: string };

const PAGE = 'ai:page:summarize';
const SELECTION = 'ai:selection';
/** On a Mac a right-click on text selects the word under it, so the page has its item there too. */
const PAGE_ANYWAY = 'ai:selection:page';
const FOR_SELECTION: Array<[AiTask, string]> = [
  ['explain', 'Explain'],
  ['translate', 'Translate'],
  ['summarize', 'Summarize'],
  ['ask', 'Ask…'],
];

// One item at the top for each case: with two or more, Chromium would tuck them under "Flecha".
const items: Item[] = [
  { id: PAGE, title: 'Summarize with AI', contexts: ['page'] },
  { id: SELECTION, title: 'AI', contexts: ['selection'] },
  ...FOR_SELECTION.map(([task, title]): Item => ({ id: `${SELECTION}:${task}`, parentId: SELECTION, title, contexts: ['selection'] })),
  { id: PAGE_ANYWAY, parentId: SELECTION, title: 'Summarize Page', contexts: ['selection'] },
];

const quiet = () => void chrome.runtime.lastError;
// Chromium remembers the items, so each is replaced, in case an update changed it. By id, not
// with removeAll(), which would also take those of the other copy of the shell (incognito.ts).
for (const { id } of items) void chrome.contextMenus.remove(id, quiet);
for (const item of items) chrome.contextMenus.create({ ...item, documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'] }, quiet);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const { menuItemId: item, frameId = 0 } = info;
  const task = item === PAGE || item === PAGE_ANYWAY ? 'summarize' : FOR_SELECTION.find(([t]) => item === `${SELECTION}:${t}`)?.[0];
  if (!task) return;
  // A page that isn't a tab is a Peek: the one of the window just clicked in.
  const inTab = tab?.id !== undefined && tab.id !== chrome.tabs.TAB_ID_NONE;
  const page = inTab ? { tab: tab.id } : { peek: (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id };
  void openAi(task, item === PAGE ? page : item === PAGE_ANYWAY ? { ...page, whole: true } : { ...page, frame: frameId });
});
