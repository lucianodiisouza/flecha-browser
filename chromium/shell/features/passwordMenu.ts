/**
 * "Fill Password" and "Suggest Strong Password" in the right-click menu of a page's fields, on
 * pages that have such fields (features/passwordFill.ts). Chromium puts an extension's items
 * (chrome.contextMenus) in that menu itself, so this needs no patch.
 */
import { fillPassword, signInKindAnywhere, suggestPassword } from './passwordFill';

const FILL = 'passwords:fill';
const SUGGEST = 'passwords:suggest';
const quiet = () => void chrome.runtime.lastError;

const items: Array<chrome.contextMenus.CreateProperties & { id: string }> = [
  { id: FILL, title: 'Fill Password' },
  { id: SUGGEST, title: 'Suggest Strong Password' },
];
// Chromium remembers the items, so each is replaced, in case an update changed it. By id, not
// with removeAll(), which would also take those of the other copy of the shell (incognito.ts).
for (const { id } of items) void chrome.contextMenus.remove(id, quiet);
for (const item of items) chrome.contextMenus.create({ ...item, contexts: ['editable'], visible: false, documentUrlPatterns: ['http://*/*', 'https://*/*'] }, quiet);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === FILL) void fillPassword(tab?.id, info.frameId);
  if (info.menuItemId === SUGGEST) void suggestPassword(tab?.id, info.frameId);
});

/** Shows the one that makes sense on the page in front; only one, since Chromium tucks two under "Flecha". */
let shown: string | undefined;
export async function showPasswordMenu() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const kind = signInKindAnywhere(tab?.id);
  if (kind === shown) return;
  shown = kind;
  void chrome.contextMenus.update(FILL, { visible: kind === 'fill' }, quiet);
  void chrome.contextMenus.update(SUGGEST, { visible: kind === 'new' }, quiet);
}
chrome.tabs.onActivated.addListener(() => void showPasswordMenu());
chrome.windows.onFocusChanged.addListener(() => void showPasswordMenu());
