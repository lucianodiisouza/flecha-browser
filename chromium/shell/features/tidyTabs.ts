/**
 * Tidy Tabs: opens the window (tidy.html) that has a model group the active Space's Today
 * tabs, and makes or undoes the folders it asks for. The window talks to the model itself
 * (tidyPage.ts); the tabs only move here, in the Store, once you apply.
 */
import type { TidyUndo, WindowView } from '../../shared/types';
import type { Store } from '../../shared/store';
import { MIN_TABS, type TidyGroup, type TidyTab } from '../lib/tidyTabs';
import { caller, flashIn, handle, windowOf } from '../hub';
import { incognito, sessionKey } from '../incognito';

const TIDY_PAGE = 'tidy.html';

/** What the last tidying of each Space did, to undo it after the window is gone. Kept for the session, as the background sleeps. */
const UNDO_KEY = sessionKey('tidyUndo');
const undos = new Map<string, TidyUndo>();
const loaded = chrome.storage.session.get(UNDO_KEY).then((saved) => {
  for (const undo of (saved[UNDO_KEY] as TidyUndo[] | undefined) ?? []) undos.set(undo.spaceId, undo);
});
const saveUndos = () => chrome.storage.session.set({ [UNDO_KEY]: [...undos.values()] });

const siteOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export function registerTidyTabs({ store, view, broadcastState }: { store: Store; view(): WindowView; broadcastState(): void }) {
  void loaded.then(() => undos.size && broadcastState());

  const canUndo = (spaceId: string) => {
    const undo = undos.get(spaceId);
    return !!undo && store.canUntidy(undo);
  };
  const undoIn = async (spaceId: string) => {
    await loaded;
    const undo = undos.get(spaceId);
    if (!undo || !store.untidyToday(undo)) return false;
    undos.delete(spaceId);
    broadcastState();
    await saveUndos();
    return true;
  };

  /** What the window shows and the model is told: a blank tab has no topic, a responsive view goes with its page, and a tab dragged out is in another window. */
  const todayTabs = (spaceId: string): TidyTab[] =>
    (store.state.spaces.find((s) => s.id === spaceId)?.today ?? []).flatMap((id) => {
      const tab = store.state.tabs[id];
      return tab && tab.url !== 'about:blank' && !tab.device && !store.tornOff(id) ? [{ id, title: tab.customTitle ?? tab.title, host: siteOf(tab.url) }] : [];
    });

  handle({
    tidyTabs: () => {
      const windowId = windowOf(caller());
      if (incognito) return flashIn(windowId, 'Incognito windows have no folders');
      const { id } = store.activeSpaceOf(view());
      if (todayTabs(id).length < MIN_TABS) return flashIn(windowId, 'Too few tabs to tidy');
      return openTidy(id);
    },
    'tidy:tabs': (spaceId: string) => todayTabs(String(spaceId)),
    /** How many folders it made. */
    'tidy:apply': async (spaceId: string, groups: TidyGroup[]) => {
      await loaded;
      const undo = store.tidyToday(String(spaceId), groups);
      if (!undo) return 0;
      undos.set(undo.spaceId, undo);
      broadcastState();
      await saveUndos();
      return undo.folders.length;
    },
    'tidy:undo': (spaceId: string) => undoIn(String(spaceId)),
    undoTidyTabs: async () => {
      const windowId = windowOf(caller());
      const undone = await undoIn(store.activeSpaceOf(view()).id);
      flashIn(windowId, undone ? 'Tabs back in Today' : 'Nothing to undo');
    },
  });
  return { canUndo };
}

async function openTidy(spaceId: string) {
  const base = chrome.runtime.getURL(TIDY_PAGE);
  // The time makes each request a new address, so asking again starts over.
  const url = `${base}#${new URLSearchParams({ space: spaceId, at: String(Date.now()) })}`;
  const open = (await chrome.tabs.query({})).find((t) => t.url?.startsWith(base));
  if (open?.id !== undefined) {
    await chrome.tabs.update(open.id, { url, active: true });
    await chrome.windows.update(open.windowId, { focused: true });
    return;
  }
  // Beside the sidebar, where the tabs and the folders to come are.
  const main = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
  const at = main?.left !== undefined && main.top !== undefined ? { left: main.left + 300, top: main.top + 72 } : {};
  await chrome.windows.create({ url, type: 'popup', focused: true, width: 440, height: 640, ...at });
}
