import type { ArchivedTab, BrowserState, DropTarget, Environment, GlassStrength, LinkRule, PinnedNode, PrivacySettings, SearchEngineId, SnoozedTab, Space, TabInfo, TabPlacement, TidyUndo, WindowBounds, WindowView } from './types';
import type { ArcImport, ImportNode } from './importApply';
import { cut, firstGrapheme, plainHost, plainPath } from './unicode.ts';
// With its extension, so the tests can load this file.
import { isLanguage, t, type Language } from './i18n.ts';

const SPACE_COLORS = ['#cdd9f7', '#f6d6cc', '#d3ecd5', '#e8d6f3', '#f5e7c4', '#cfe8ec'];
const SPACE_EMOJIS = ['🏠', '💼', '🎨', '📚', '🧪', '🎮'];
const ARCHIVE_LIMIT = 500;

type Location = { space?: Space; zone: 'today' | 'pinned' | 'favorites' };

/** Where the state lives: a file in Electron, extension storage in the Chromium build. */
export interface StatePersistence {
  load(): BrowserState | undefined;
  save(json: string): void;
}

const randomUUID = () => crypto.randomUUID();

/**
 * Spaces, tabs and settings are one state, shared by every window. What a window shows of it
 * is its WindowView: anything about "the active Space" or "the active tab" takes the view of
 * the window it is for. A tab's page is on screen in one window at most, so a window that
 * shows a tab takes it from the window that had it (`settleViews`).
 */
export class Store {
  state: BrowserState;
  /** The open windows' views, the window last in front first. */
  views: WindowView[] = [];
  private saveTimer?: ReturnType<typeof setTimeout>;
  private listeners: Array<() => void> = [];

  constructor(private persistence: StatePersistence) {
    this.state = this.load() ?? this.initialState();
    cleanNotes(this.state);
  }

  onChange(fn: () => void) {
    this.listeners.push(fn);
  }

  // ---- windows ------------------------------------------------------------------------

  /**
   * A view for a new window, in the Space of `from` (the window it was opened from) or of the
   * window last in front. It shows no tab, unless `resume` is set: the window a session begins
   * with takes up where the last one left off, with the saved active tabs and their history.
   */
  createView(opts: { from?: WindowView; resume?: boolean } = {}): WindowView {
    const activeSpaceId = opts.from?.activeSpaceId ?? this.state.activeSpaceId;
    return {
      activeSpaceId,
      activeTabs: opts.resume ? {} : { [activeSpaceId]: null },
      recent: {},
      sidebarVisible: this.state.sidebarVisible,
      ...(opts.resume ? { inheritsHistory: true } : {}),
    };
  }

  /** A window opened: its view takes part from now on. Returns the view. */
  attachView(view: WindowView): WindowView {
    if (!this.views.includes(view)) this.views.push(view);
    this.changed();
    return view;
  }

  /** A window closed. */
  detachView(view: WindowView) {
    if (!this.views.includes(view)) return;
    this.views = this.views.filter((v) => v !== view);
    // The last window left has every Space and tab, or there would be no way to the others.
    if (this.views.length && this.views.every((v) => v.only)) delete this.views[0].only;
    this.changed();
  }

  /** Opens `view` with `tabId` as its only tab, which leaves the other windows' lists until this window closes. */
  tearOff(view: WindowView, tabId: string) {
    view.only = [];
    this.own(view, tabId);
    this.attachView(view);
    this.focusView(view);
    this.activate(view, tabId);
  }

  /** `tabId` was picked, opened or dropped in `view`'s window: a window that had it as its own lets go of it. */
  private own(view: WindowView, tabId: string) {
    for (const v of this.views) if (v !== view && v.only) v.only = v.only.filter((id) => id !== tabId);
    if (view.only && !view.only.includes(tabId)) view.only.push(tabId);
  }

  /** Whether the tab was dragged out into a window of its own. */
  tornOff(tabId: string) {
    return this.views.some((v) => v.only?.includes(tabId));
  }

  /** Whether `view`'s window lists this tab. */
  private lists(view: WindowView, tabId: string) {
    return view.only ? view.only.includes(tabId) : !this.tornOff(tabId);
  }

  /** The tabs `view`'s window lists in the Space it shows, in sidebar order. */
  listedTabIds(view: WindowView): string[] {
    return this.allTabIds(this.activeSpaceOf(view)).filter((id) => this.lists(view, id));
  }

  /** `stateFor`, with just the Spaces and tabs `view`'s window lists: what its sidebar shows. */
  listFor(view: WindowView): BrowserState {
    const state = this.stateFor(view);
    if (!this.views.some((v) => v.only)) return state;
    const mine = (ids: string[]) => ids.filter((id) => this.lists(view, id));
    const pinned = (nodes: PinnedNode[]): PinnedNode[] =>
      nodes.flatMap((n): PinnedNode[] => (n.kind === 'folder' ? [{ ...n, children: pinned(n.children) }] : this.lists(view, n.tabId) ? [n] : []));
    const spaces = view.only ? state.spaces.filter((s) => s.id === state.activeSpaceId || view.only!.some((id) => this.locate(id)?.space?.id === s.id)) : state.spaces;
    return {
      ...state,
      favorites: mine(state.favorites),
      spaces: spaces.map((s) => ({
        ...s,
        ...(s.favorites ? { favorites: mine(s.favorites) } : {}),
        // Without their folders in a window of its own tabs: a closed one would hide them.
        pinned: view.only ? mine(pinnedTabIds(s.pinned)).map((tabId) => ({ kind: 'tab' as const, tabId })) : pinned(s.pinned),
        today: mine(s.today),
      })),
    };
  }

  /** A window came to the front: the saved state follows it. */
  focusView(view: WindowView) {
    if (this.views[0] === view || !this.views.includes(view)) return;
    this.views = [view, ...this.views.filter((v) => v !== view)];
    this.changed();
  }

  activeSpaceOf(view: WindowView): Space {
    return this.state.spaces.find((s) => s.id === view.activeSpaceId) ?? this.state.spaces[0];
  }

  /** The tab `view` has open in `space`; where the window hasn't been yet, the tab it would start with. */
  activeTabIdIn(view: WindowView, space: Space): string | undefined {
    const own = view.activeTabs[space.id];
    return own === undefined ? space.activeTabId : (own ?? undefined);
  }

  activeTabOf(view: WindowView): TabInfo | undefined {
    const id = this.activeTabIdIn(view, this.activeSpaceOf(view));
    return id ? this.state.tabs[id] : undefined;
  }

  /** The other window that has `tabId` on screen, if one does. */
  shownElsewhere(tabId: string, view: WindowView): WindowView | undefined {
    return this.views.find((v) => v !== view && this.visibleTabIds(v).includes(tabId));
  }

  /** When `view`'s window last showed a tab; undefined if it never did. */
  lastShown(view: WindowView, tabId: string): number | undefined {
    return view.recent[tabId] ?? (view.inheritsHistory ? this.state.tabs[tabId]?.lastActive : undefined);
  }

  /** The state as `view`'s window sees it: its Space, its tab in each Space, its sidebar. */
  stateFor(view: WindowView): BrowserState {
    return {
      ...this.state,
      activeSpaceId: this.activeSpaceOf(view).id,
      sidebarVisible: view.sidebarVisible,
      spaces: this.state.spaces.map((space) => ({ ...space, activeTabId: this.activeTabIdIn(view, space) })),
    };
  }

  /**
   * The Today tab a window goes on to when the one it showed is gone: the tab now at `index`,
   * or the nearest one after or before it that no other window has on screen.
   */
  private nextInToday(view: WindowView, space: Space, index: number): string | null {
    const at = Math.min(index, space.today.length - 1);
    const nearest = [...space.today.slice(at), ...space.today.slice(0, Math.max(at, 0)).reverse()];
    return nearest.find((id) => this.lists(view, id) && !this.shownElsewhere(id, view)) ?? null;
  }

  private setActive(view: WindowView, space: Space, tabId: string | undefined) {
    view.activeTabs[space.id] = tabId ?? null;
    if (tabId) view.recent[tabId] = Date.now();
  }

  allTabIds(space: Space): string[] {
    return [...favoritesOf(this.state, space), ...pinnedTabIds(space.pinned), ...space.today];
  }

  /** A shared favorite has no Space; one of a Space's own favorites has that Space. */
  locate(tabId: string): Location | undefined {
    if (this.state.favorites.includes(tabId)) return { zone: 'favorites' };
    for (const space of this.state.spaces) {
      if (space.favorites?.includes(tabId)) return { space, zone: 'favorites' };
      if (space.today.includes(tabId)) return { space, zone: 'today' };
      if (pinnedTabIds(space.pinned).includes(tabId)) return { space, zone: 'pinned' };
    }
    return undefined;
  }

  /** A Today tab in the active Space, or in `spaceId`'s (Air Traffic Control), which then becomes the active Space. */
  addTab(view: WindowView, url: string, opts: { activate?: boolean; afterTabId?: string; spaceId?: string } = {}): TabInfo {
    const tab: TabInfo = { id: randomUUID(), url, title: url, lastActive: Date.now() };
    this.state.tabs[tab.id] = tab;
    const target = opts.spaceId ? this.state.spaces.find((s) => s.id === opts.spaceId) : undefined;
    if (target && opts.activate !== false) view.activeSpaceId = target.id;
    const space = target ?? this.activeSpaceOf(view);
    const after = opts.afterTabId ? space.today.indexOf(opts.afterTabId) : -1;
    space.today.splice(after + 1, 0, tab.id);
    this.own(view, tab.id);
    if (opts.activate !== false) this.setActive(view, space, tab.id);
    this.changed(view);
    return tab;
  }

  /** Shows a tab in `view`'s window; a window that had it on screen lets go of it. */
  activate(view: WindowView, tabId: string) {
    const tab = this.state.tabs[tabId];
    if (!tab) return;
    const loc = this.locate(tabId);
    if (loc?.space) view.activeSpaceId = loc.space.id;
    this.own(view, tabId);
    this.setActive(view, this.activeSpaceOf(view), tabId);
    tab.lastActive = Date.now();
    this.changed(view);
  }

  updateTab(tabId: string, patch: Partial<TabInfo>) {
    const tab = this.state.tabs[tabId];
    if (!tab) return;
    const keys = Object.keys(patch) as Array<keyof TabInfo>;
    if (keys.every((k) => tab[k] === patch[k])) return;
    Object.assign(tab, patch);
    this.changed();
  }

  /**
   * Today tabs are archived and removed. Pinned tabs and favorites stay in the
   * sidebar and only unload, going back to their home URL (Arc's behaviour).
   * Without `keep`, a Today tab leaves nothing in the archive.
   * `goOn`: a window that showed it goes on to the next one; otherwise it shows none.
   */
  closeTab(tabId: string, { keep = true, goOn = true } = {}): 'removed' | 'unloaded' {
    const tab = this.state.tabs[tabId];
    const loc = this.locate(tabId);
    if (!tab || !loc) return 'removed';

    if (loc.zone !== 'today' || !loc.space) {
      if (tab.homeUrl) tab.url = tab.homeUrl;
      delete tab.history;
      delete tab.scroll;
      for (const s of this.state.spaces) {
        if (s.activeTabId === tabId) s.activeTabId = undefined;
        for (const view of this.views) if (view.activeTabs[s.id] === tabId) view.activeTabs[s.id] = null;
      }
      for (const view of this.views) if (view.only) view.only = view.only.filter((id) => id !== tabId);
      this.changed();
      return 'unloaded';
    }

    if (keep) this.archive(tab);
    this.letGo(tab, loc.space, loc.space.today.indexOf(tabId));
    this.dropToday(loc.space, tabId, goOn);
    this.changed();
    return 'removed';
  }

  /** Takes a tab out of a Space's Today list, and out of the sidebar. */
  private dropToday(space: Space, tabId: string, goOn = true) {
    const index = space.today.indexOf(tabId);
    space.today.splice(index, 1);
    delete this.state.tabs[tabId];
    // The windows that showed it go on to the tab that took its place in Today.
    if (space.activeTabId === tabId) space.activeTabId = goOn ? space.today[Math.min(index, space.today.length - 1)] : undefined;
    for (const view of this.views) if (view.activeTabs[space.id] === tabId) view.activeTabs[space.id] = goOn ? this.nextInToday(view, space, index) : null;
  }

  /**
   * Puts a tab away until `wakeAt`: it leaves Today and comes back there. A pinned tab or a
   * favorite keeps its place and unloads, as when closed; the page it was on comes back as a
   * Today tab, with an id of its own. Returns nothing if there was no page to snooze.
   */
  snoozeTab(view: WindowView, tabId: string, wakeAt: number): SnoozedTab | undefined {
    const tab = this.state.tabs[tabId];
    const loc = this.locate(tabId);
    if (!tab || !loc || tab.url === 'about:blank') return undefined;
    const pinned = loc.zone !== 'today' || !loc.space;
    const item: SnoozedTab = { id: pinned ? randomUUID() : tabId, url: tab.url, title: tab.title, spaceId: (loc.space ?? this.activeSpaceOf(view)).id, wakeAt };
    if (tab.favicon) item.favicon = tab.favicon;
    if (tab.muted) item.muted = true;
    if (tab.scroll) item.scroll = tab.scroll;
    // A pinned tab's own name is the pin's, not the page's.
    if (tab.customTitle && !pinned) item.customTitle = tab.customTitle;
    this.state.snoozed = [...(this.state.snoozed ?? []), item];
    if (pinned) this.closeTab(tabId);
    else this.dropToday(loc.space!, tabId);
    this.changed();
    return item;
  }

  /** Where a snoozed tab's page was scrolled, once the page has said. */
  setSnoozedScroll(id: string, scroll: TabInfo['scroll']) {
    if (!this.state.snoozed?.some((s) => s.id === id)) return;
    this.state.snoozed = this.state.snoozed.map((s) => (s.id === id ? { ...s, scroll } : s));
    this.changed();
  }

  /** Brings back the snoozed tabs that are due, marked so; no window goes to them. */
  wakeSnoozed(now = Date.now()): TabInfo[] {
    // Anything that isn't a time to come is due: better back early than never.
    const due = (this.state.snoozed ?? []).filter((s) => !(s.wakeAt > now)).sort((a, b) => a.wakeAt - b.wakeAt);
    const tabs = due.map((item) => Object.assign(this.unsnooze(item), { returned: true }));
    if (tabs.length) this.changed();
    return tabs;
  }

  /** Brings a snoozed tab back now, and shows it. */
  openSnoozed(view: WindowView, id: string) {
    const item = this.state.snoozed?.find((s) => s.id === id);
    if (item) this.activate(view, this.unsnooze(item).id);
  }

  /** A snoozed tab won't come back: it goes to the archive, as a closed tab does. */
  cancelSnoozed(id: string) {
    const item = this.state.snoozed?.find((s) => s.id === id);
    if (!item) return;
    this.state.snoozed = this.state.snoozed!.filter((s) => s !== item);
    this.archive(item);
    this.changed();
  }

  /** At the top of Today in its Space, or in the active one if that is gone. */
  private unsnooze(item: SnoozedTab): TabInfo {
    this.state.snoozed = this.state.snoozed!.filter((s) => s !== item);
    const { spaceId, wakeAt: _wakeAt, ...kept } = item;
    const space = this.state.spaces.find((s) => s.id === spaceId) ?? this.frontSpace;
    // Used just now, as far as the auto-archive goes: it wasn't there to be looked at.
    const tab: TabInfo = { ...kept, lastActive: Date.now() };
    this.state.tabs[tab.id] = tab;
    space.today.unshift(tab.id);
    return tab;
  }

  /** Moves a tab between favorites, pinned (optionally into a folder) and today, in `view`'s Space. */
  moveTab(view: WindowView, tabId: string, target: DropTarget) {
    const tab = this.state.tabs[tabId];
    const from = this.locate(tabId);
    if (!tab || !from || target.beforeTabId === tabId) return;
    const space = from.space ?? this.activeSpaceOf(view);
    const targetSpace = this.activeSpaceOf(view);

    // Moving a tab out of its split ends the split
    if (space.split?.includes(tabId)) {
      delete space.split;
      delete space.splitMode;
    }

    this.own(view, tabId);
    this.detach(tabId, space);
    const insert = (list: string[]) => {
      const i = target.beforeTabId ? list.indexOf(target.beforeTabId) : -1;
      list.splice(i < 0 ? list.length : i, 0, tabId);
    };

    if (target.zone === 'favorites') {
      insert(this.favoritesList(targetSpace));
    } else if (target.zone === 'today') {
      insert(targetSpace.today);
    } else {
      const parent = target.folderId ? findFolder(targetSpace.pinned, target.folderId)?.children : undefined;
      const list = parent ?? (target.beforeTabId ? findParentList(targetSpace.pinned, target.beforeTabId) : undefined) ?? targetSpace.pinned;
      const i = target.beforeTabId ? list.findIndex((n) => nodeId(n) === target.beforeTabId) : -1;
      list.splice(i < 0 ? list.length : i, 0, { kind: 'tab', tabId });
    }

    if (target.zone === 'today') delete tab.homeUrl;
    else tab.homeUrl ??= tab.url;
    // It left its Space (settleViews): the windows that showed it there show nothing.
    this.changed(view);
  }

  /**
   * Moves a tab anywhere, in any Space (Settings' tab manager). Unlike `moveTab`, the target
   * names its Space. Returns whether it moved.
   */
  placeTab(tabId: string, to: TabPlacement): boolean {
    const tab = this.state.tabs[tabId];
    if (!tab || !this.locate(tabId) || to.beforeId === tabId || !this.placementExists(to)) return false;
    this.detachEverywhere(tabId);
    this.insert(tabId, to);
    if (to.zone === 'today') delete tab.homeUrl;
    else tab.homeUrl ??= tab.url;
    this.changed();
    return true;
  }

  /** A new pinned tab, favorite or Today tab that isn't opened yet. */
  createTab(url: string, title: string, to: TabPlacement): TabInfo | undefined {
    if (!this.placementExists(to)) return undefined;
    const tab: TabInfo = { id: randomUUID(), url, title: title || url, lastActive: Date.now() };
    if (to.zone !== 'today') tab.homeUrl = url;
    this.state.tabs[tab.id] = tab;
    this.insert(tab.id, to);
    this.changed();
    return tab;
  }

  /**
   * Deletes tabs for good, wherever they are: pinned tabs and favorites too, which
   * `closeTab` only unloads. They go to the archive, so they can still be found. Returns the removed ids.
   */
  removeTabs(tabIds: string[]): string[] {
    const removed = tabIds.filter((id) => this.state.tabs[id] && this.locate(id));
    for (const id of removed) {
      this.detachEverywhere(id);
      this.archive(this.state.tabs[id]);
      delete this.state.tabs[id];
    }
    if (!removed.length) return [];
    this.changed();
    return removed;
  }

  /** Puts `tabId` next to `withTabId` (or the active tab), on the right unless `side` says otherwise. */
  splitWith(view: WindowView, tabId: string, side: 'left' | 'right' = 'right', withTabId?: string) {
    const space = this.activeSpaceOf(view);
    const current = withTabId ?? this.activeTabIdIn(view, space);
    if (!current || current === tabId || !this.allTabIds(space).includes(tabId) || !this.allTabIds(space).includes(current)) return;
    for (const id of [tabId, current]) this.own(view, id);
    space.split = side === 'left' ? [tabId, current] : [current, tabId];
    delete space.splitMode;

    // Keep split tabs adjacent in today if current is in today
    if (space.today.includes(current)) {
      if (!space.today.includes(tabId)) {
        this.detach(tabId, space);
        const idx = space.today.indexOf(current);
        space.today.splice(side === 'left' ? idx : idx + 1, 0, tabId);
      } else {
        space.today = space.today.filter((id) => id !== tabId);
        const idx = space.today.indexOf(current);
        space.today.splice(side === 'left' ? idx : idx + 1, 0, tabId);
      }
    }
    this.setActive(view, space, tabId);
    this.state.tabs[tabId].lastActive = Date.now();
    this.changed(view);
  }

  /** Opens the active page again as a phone-sized mirror, side by side. Returns the mirror's id. */
  openResponsive(view: WindowView): string | undefined {
    const space = this.activeSpaceOf(view);
    const source = this.activeTabOf(view);
    if (!source) return undefined;
    const mirror = this.addTab(view, source.url, { activate: false, afterTabId: space.today.includes(source.id) ? source.id : undefined });
    mirror.device = 'mobile';
    mirror.title = source.title;
    space.split = [source.id, mirror.id];
    space.splitMode = 'responsive';
    this.changed(view);
    return mirror.id;
  }

  setSplitRatio(view: WindowView, ratio: number) {
    const space = this.activeSpaceOf(view);
    if (!space.split) return;
    space.splitRatio = Math.min(0.8, Math.max(0.2, ratio));
    this.changed();
  }

  /** Puts each half of the split on the other side; the divider keeps each page's width. */
  swapSplit(view: WindowView) {
    const space = this.activeSpaceOf(view);
    if (!space.split || space.splitMode === 'responsive') return;
    const [left, right] = space.split;
    space.split = [right, left];
    if (space.splitRatio !== undefined) space.splitRatio = 1 - space.splitRatio;
    const [i, j] = [space.today.indexOf(left), space.today.indexOf(right)];
    if (i >= 0 && j >= 0) [space.today[i], space.today[j]] = [right, left];
    this.changed();
  }

  /** Ends the split. A responsive mirror has no life of its own, so its id is returned for closing. */
  unsplit(view: WindowView): string | undefined {
    const space = this.activeSpaceOf(view);
    if (!space.split) return undefined;
    const mirror = space.splitMode === 'responsive' ? space.split[1] : undefined;
    delete space.split;
    delete space.splitMode;
    this.changed();
    return mirror;
  }

  /** The tabs on screen in `view`'s window right now: the active tab, or both halves of its split. */
  visibleTabIds(view: WindowView): string[] {
    const space = this.activeSpaceOf(view);
    return shownWith(space, this.activeTabIdIn(view, space));
  }

  /** Moves a tab into another Space's today list (pinned tabs and a Space's own favorites keep their place there). */
  moveToSpace(tabId: string, spaceId: string) {
    const from = this.locate(tabId);
    const to = this.state.spaces.find((s) => s.id === spaceId);
    if (!from?.space || !to || from.space === to) return;
    this.detach(tabId, from.space);
    if (from.zone === 'pinned') to.pinned.push({ kind: 'tab', tabId });
    else if (from.zone === 'favorites') this.favoritesList(to).push(tabId);
    else to.today.unshift(tabId);
    if (from.space.activeTabId === tabId) from.space.activeTabId = from.space.today[0];
    for (const view of this.views) if (view.activeTabs[from.space.id] === tabId) view.activeTabs[from.space.id] = this.nextInToday(view, from.space, 0);
    this.changed();
  }

  /** Closes the today tabs `view`'s window lists after `tabId`, or all others when `others` is set. Returns their ids. */
  closeTodayTabs(view: WindowView, tabId: string, which: 'below' | 'others'): string[] {
    const space = this.locate(tabId)?.space;
    if (!space) return [];
    const index = space.today.indexOf(tabId);
    const ids = space.today.filter((id, i) => this.lists(view, id) && (which === 'below' ? i > index : id !== tabId));
    for (const id of ids) this.closeTab(id);
    return ids;
  }

  togglePin(view: WindowView, tabId: string) {
    const loc = this.locate(tabId);
    this.moveTab(view, tabId, { zone: loc?.zone === 'today' ? 'pinned' : 'today' });
  }

  toggleFavorite(view: WindowView, tabId: string) {
    const loc = this.locate(tabId);
    this.moveTab(view, tabId, { zone: loc?.zone === 'favorites' ? 'today' : 'favorites' });
  }

  /** In the Space `where` names (`view`'s, to say the one its window shows), optionally inside a folder. Returns the new folder's id. */
  newFolder(name = t('New Folder'), where: { view?: WindowView; spaceId?: string; parentId?: string } = {}): string | undefined {
    const space = where.spaceId ? this.state.spaces.find((s) => s.id === where.spaceId) : where.view && this.activeSpaceOf(where.view);
    const list = where.parentId ? (space && findFolder(space.pinned, where.parentId))?.children : space?.pinned;
    if (!list) return undefined;
    const id = randomUUID();
    list.push({ kind: 'folder', id, name: cut(name.trim(), 80) || t('New Folder'), open: true, children: [] });
    this.changed();
    return id;
  }

  toggleFolder(folderId: string) {
    const folder = this.findFolder(folderId)?.folder;
    if (!folder) return;
    folder.open = !folder.open;
    this.changed();
  }

  renameFolder(folderId: string, name: string) {
    const folder = this.findFolder(folderId)?.folder;
    if (!folder || !name.trim()) return;
    folder.name = name.trim();
    this.changed();
  }

  /**
   * Removes a folder. Its tabs (and subfolders) take its place when `keepTabs` is set;
   * otherwise they are deleted too. Returns the ids of deleted tabs.
   */
  deleteFolder(folderId: string, keepTabs: boolean): string[] {
    const found = this.findFolder(folderId);
    if (!found) return [];
    const { folder, parent } = found;
    parent.splice(parent.indexOf(folder), 1, ...(keepTabs ? folder.children : []));
    const removed = keepTabs ? [] : pinnedTabIds(folder.children);
    for (const id of removed) {
      this.archive(this.state.tabs[id]);
      delete this.state.tabs[id];
    }
    this.changed();
    return removed;
  }

  /** Moves a folder within the pinned tabs of any Space; never into itself. Returns whether it moved. */
  moveFolder(folderId: string, to: { spaceId: string; folderId?: string; beforeId?: string }): boolean {
    const found = this.findFolder(folderId);
    const space = this.state.spaces.find((s) => s.id === to.spaceId);
    if (!found || !space || to.beforeId === folderId) return false;
    if (to.folderId && (to.folderId === folderId || findFolder(found.folder.children, to.folderId))) return false;
    const list = to.folderId ? findFolder(space.pinned, to.folderId)?.children : space.pinned;
    if (!list) return false;
    const from = this.state.spaces.find((s) => findFolder(s.pinned, folderId));
    found.parent.splice(found.parent.indexOf(found.folder), 1);
    const i = to.beforeId ? list.findIndex((n) => nodeId(n) === to.beforeId) : -1;
    list.splice(i < 0 ? list.length : i, 0, found.folder);
    // The Space it left shows its next tab, in each window, if the one on screen went with the
    // folder, as moveToSpace does.
    if (from && from !== space) {
      const moved = pinnedTabIds(found.folder.children);
      if (from.activeTabId && moved.includes(from.activeTabId)) from.activeTabId = from.today[0];
      for (const view of this.views) {
        const own = view.activeTabs[from.id];
        if (own && moved.includes(own)) view.activeTabs[from.id] = this.nextInToday(view, from, 0);
      }
    }
    this.changed();
    return true;
  }

  /**
   * Tidy Tabs: each group of the Space's Today tabs becomes a pinned folder. Tabs that have left
   * Today since are passed over, and a group with fewer than two left isn't made. Returns what
   * `untidyToday` needs, or undefined when nothing changed.
   */
  tidyToday(spaceId: string, groups: Array<{ name: string; tabs: string[] }>): TidyUndo | undefined {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space) return undefined;
    const undo: TidyUndo = { spaceId, today: [...space.today], folders: [], ...(space.pinnedCollapsed ? { pinnedCollapsed: true } : {}) };
    for (const { name, tabs } of groups) {
      const ids = space.today.filter((id) => tabs.includes(id));
      if (ids.length < 2) continue;
      const id = randomUUID();
      space.pinned.push({ kind: 'folder', id, name: name.trim().slice(0, 80) || 'New Folder', open: true, children: ids.map((tabId) => ({ kind: 'tab', tabId })) });
      space.today = space.today.filter((tabId) => !ids.includes(tabId));
      for (const tabId of ids) this.state.tabs[tabId].homeUrl ??= this.state.tabs[tabId].url;
      undo.folders.push(id);
    }
    if (!undo.folders.length) return undefined;
    delete space.pinnedCollapsed;
    this.changed();
    return undo;
  }

  /** What's left of a `tidyToday`: its folders that are still there, and the tabs it put in them. */
  private tidied({ spaceId, today, folders }: TidyUndo) {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    const made = space ? folders.flatMap((id) => findFolder(space.pinned, id) ?? []) : [];
    const back = new Set(made.flatMap((folder) => pinnedTabIds(folder.children)).filter((id) => today.includes(id)));
    return space && back.size ? { space, made, back } : undefined;
  }

  /** Whether `untidyToday` has something to put back. */
  canUntidy(undo: TidyUndo): boolean {
    return !!this.tidied(undo);
  }

  /**
   * Undoes `tidyToday`: the tabs still in its folders go back to their places in Today. A folder
   * that got other tabs since stays, with those. Returns whether anything went back.
   */
  untidyToday(undo: TidyUndo): boolean {
    const left = this.tidied(undo);
    if (!left) return false;
    const { space, made, back } = left;
    const { today, pinnedCollapsed } = undo;
    for (const folder of made) {
      for (const id of back) removePinned(folder.children, id);
      const parent = findParentList(space.pinned, folder.id)!;
      if (!folder.children.length) parent.splice(parent.indexOf(folder), 1);
    }
    today.forEach((id, i) => {
      if (!back.has(id)) return;
      delete this.state.tabs[id].homeUrl;
      // Behind the tab that was before it, else ahead of the one that was after it.
      const before = today.slice(0, i).findLast((other) => space.today.includes(other));
      const after = today.slice(i + 1).find((other) => space.today.includes(other));
      const at = before ? space.today.indexOf(before) + 1 : after ? space.today.indexOf(after) : space.today.length;
      space.today.splice(at, 0, id);
    });
    if (pinnedCollapsed) space.pinnedCollapsed = true;
    this.changed();
    return true;
  }

  /** `view`'s window switches to the new Space; without one nothing does (Settings adds a Space without leaving the current one). */
  newSpace(view?: WindowView): Space {
    const n = this.state.spaces.length;
    const space: Space = {
      id: randomUUID(),
      name: t('Space {n}', { n: n + 1 }),
      emoji: SPACE_EMOJIS[n % SPACE_EMOJIS.length],
      color: SPACE_COLORS[n % SPACE_COLORS.length],
      pinned: [],
      today: [],
      // New Spaces keep their own cookies and logins, as people expect from Arc's Spaces and profiles;
      // the Space editor, which opens right after, has the switch to share them instead.
      isolated: true,
    };
    this.state.spaces.push(space);
    if (view) view.activeSpaceId = space.id;
    this.changed(view);
    return space;
  }

  /** Reorders the Spaces: `spaceId` goes before `beforeSpaceId`, or last. */
  moveSpace(spaceId: string, beforeSpaceId?: string) {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space || beforeSpaceId === spaceId) return;
    const spaces = this.state.spaces.filter((s) => s !== space);
    const i = beforeSpaceId ? spaces.findIndex((s) => s.id === beforeSpaceId) : -1;
    spaces.splice(i < 0 ? spaces.length : i, 0, space);
    this.state.spaces = spaces;
    this.changed();
  }

  /** Name, emoji and colour. Invalid values are ignored rather than stored. */
  updateSpace(spaceId: string, patch: { name?: string; emoji?: string; color?: string }) {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space) return;
    const name = typeof patch.name === 'string' ? cut(patch.name.trim(), 40) : '';
    if (name) space.name = name;
    if (typeof patch.emoji === 'string') space.emoji = firstGrapheme(patch.emoji);
    if (typeof patch.color === 'string' && /^#[0-9a-f]{6}$/i.test(patch.color)) space.color = patch.color.toLowerCase();
    this.changed();
  }

  /** A Space's note, empty if it has none. */
  noteOf(spaceId: string): string {
    return this.state.spaces.find((s) => s.id === spaceId)?.note ?? '';
  }

  /**
   * Saves a Space's note, kept as it is typed (spaces and blank lines too) up to NOTE_LIMIT.
   * Returns the note as stored, or undefined for a Space that isn't there (deleted while an edit
   * was on its way). An empty note is no note.
   */
  setNote(spaceId: string, text: string): string | undefined {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space) return undefined;
    const note = clampNote(text);
    const before = hasNote(space.note);
    if (note === (space.note ?? '')) return note;
    if (note) space.note = note;
    else delete space.note;
    // Typing in a note isn't a change the sidebar draws; only a note coming or going is.
    if (before !== hasNote(note)) this.changed();
    else this.scheduleSave();
    return note;
  }

  setPinnedCollapsed(spaceId: string, collapsed: boolean) {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space || !!space.pinnedCollapsed === collapsed) return;
    if (collapsed) space.pinnedCollapsed = true;
    else delete space.pinnedCollapsed;
    this.changed();
  }

  /** Returns the ids of tabs that were dropped, so their views can be destroyed. */
  deleteSpace(spaceId: string): string[] {
    if (this.state.spaces.length < 2) return [];
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space) return [];
    const ids = [...(space.favorites ?? []), ...pinnedTabIds(space.pinned), ...space.today];
    for (const id of ids) delete this.state.tabs[id];
    this.state.spaces = this.state.spaces.filter((s) => s !== space);
    // Its Air Traffic Control rules have nowhere to send links.
    if (this.state.linkRules) this.state.linkRules = this.state.linkRules.filter((r) => r.spaceId !== spaceId);
    // Windows that showed it go to the first Space (settleViews).
    if (this.state.activeSpaceId === spaceId) this.state.activeSpaceId = this.state.spaces[0].id;
    this.changed();
    return ids;
  }

  /** Returns the space's tab ids: their pages must be reopened in the new session. */
  setIsolated(spaceId: string, isolated: boolean): string[] {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space) return [];
    space.isolated = isolated;
    this.changed();
    return [...(space.favorites ?? []), ...pinnedTabIds(space.pinned), ...space.today];
  }

  switchSpace(view: WindowView, spaceId: string) {
    if (!this.state.spaces.some((s) => s.id === spaceId)) return;
    view.activeSpaceId = spaceId;
    this.changed(view);
  }

  /** Archives every today tab `view`'s window lists in its Space. Returns the removed ids. */
  clearToday(view: WindowView): string[] {
    const space = this.activeSpaceOf(view);
    const index = new Map(space.today.map((id, i) => [id, i]));
    const ids = space.today.filter((id) => this.lists(view, id));
    space.today = space.today.filter((id) => !ids.includes(id));
    for (const id of ids) {
      this.archive(this.state.tabs[id]);
      this.letGo(this.state.tabs[id], space, index.get(id)!);
      delete this.state.tabs[id];
    }
    // The windows that showed one of them show nothing (settleViews).
    if (space.activeTabId && ids.includes(space.activeTabId)) space.activeTabId = undefined;
    this.changed(view);
    return ids;
  }

  /** Arc's auto-archive: today tabs untouched for a while go away on their own. */
  archiveStale(): string[] {
    const hours = this.state.archiveAfterHours ?? 12;
    if (hours === 0) return [];
    const cutoff = Date.now() - hours * 60 * 60 * 1000;
    const removed: string[] = [];
    for (const space of this.state.spaces) {
      space.today = space.today.filter((id, index) => {
        const tab = this.state.tabs[id];
        // One back from a snooze waits until you've seen it.
        if (!tab || tab.returned || id === space.activeTabId || this.views.some((v) => v.activeTabs[space.id] === id) || tab.lastActive >= cutoff) return true;
        this.archive(tab);
        this.letGo(tab, space, index);
        delete this.state.tabs[id];
        removed.push(id);
        return false;
      });
    }
    if (removed.length) this.changed();
    return removed;
  }

  popArchive() {
    const item = this.state.archive.shift();
    if (item) this.changed();
    return item;
  }

  setSearchEngine(id: SearchEngineId) {
    this.state.searchEngine = id;
    this.changed();
  }

  setEnvironments(environments: Environment[]) {
    this.state.environments = environments;
    this.changed();
  }

  setConsoleBadgeHiddenHosts(hosts: string[]) {
    this.state.consoleBadgeHiddenHosts = hosts;
    this.changed();
  }

  setDownloads(options: { folder?: string; askWhereToSave?: boolean }) {
    if (options.folder !== undefined) this.state.downloadsFolder = options.folder;
    if (options.askWhereToSave !== undefined) this.state.askWhereToSave = options.askWhereToSave;
    this.changed();
  }

  setAgent(agent: Partial<NonNullable<BrowserState['agent']>> & { enabled: boolean; token: string }) {
    this.state.agent = { ...this.state.agent, ...agent };
    this.changed();
  }

  setSpacesBackup(patch: Partial<NonNullable<BrowserState['spacesBackup']>>) {
    this.state.spacesBackup = { enabled: false, ...this.state.spacesBackup, ...patch };
    this.changed();
  }

  setTorrents(torrents: BrowserState['torrents']) {
    this.state.torrents = torrents;
    this.changed();
  }

  sitePermission(origin: string, permission: string) {
    return this.state.sitePermissions?.[origin]?.[permission];
  }

  /** `undefined` forgets the decision, so the site asks again next time. */
  setSitePermission(origin: string, permission: string, decision: 'allow' | 'block' | undefined) {
    const all = (this.state.sitePermissions ??= {});
    const site = (all[origin] ??= {});
    if (decision) site[permission] = decision;
    else delete site[permission];
    if (!Object.keys(site).length) delete all[origin];
    this.changed();
  }

  setPreferences(prefs: { theme?: 'system' | 'light' | 'dark'; peekPinnedLinks?: boolean; peekShiftClick?: boolean; monochromeIcons?: boolean; compactFavorites?: boolean; glass?: boolean; glassStrength?: GlassStrength; darkPages?: boolean; sectionTitles?: boolean; spaceNameFirst?: boolean; restoreWindows?: boolean }) {
    if (prefs.theme && ['system', 'light', 'dark'].includes(prefs.theme)) this.state.theme = prefs.theme;
    if (typeof prefs.peekPinnedLinks === 'boolean') this.state.peekPinnedLinks = prefs.peekPinnedLinks;
    if (typeof prefs.peekShiftClick === 'boolean') this.state.peekShiftClick = prefs.peekShiftClick;
    if (typeof prefs.monochromeIcons === 'boolean') this.state.monochromeIcons = prefs.monochromeIcons;
    if (typeof prefs.compactFavorites === 'boolean') this.state.compactFavorites = prefs.compactFavorites;
    if (typeof prefs.glass === 'boolean') this.state.glass = prefs.glass;
    if (prefs.glassStrength && ['subtle', 'normal', 'strong'].includes(prefs.glassStrength)) this.state.glassStrength = prefs.glassStrength;
    if (typeof prefs.darkPages === 'boolean') this.state.darkPages = prefs.darkPages;
    if (typeof prefs.sectionTitles === 'boolean') this.state.sectionTitles = prefs.sectionTitles;
    if (typeof prefs.spaceNameFirst === 'boolean') this.state.spaceNameFirst = prefs.spaceNameFirst;
    if (typeof prefs.restoreWindows === 'boolean') this.state.restoreWindows = prefs.restoreWindows;
    this.changed();
  }

  /** Dark Mode for one site. A choice that matches the one for every site isn't kept. */
  setDarkSite(site: string, on: boolean) {
    const sites = (this.state.darkSites ??= {});
    if (on === !!this.state.darkPages) delete sites[site];
    else sites[site] = on;
    this.changed();
  }

  setOnboarded(done: boolean) {
    this.state.onboarded = done;
    this.changed();
  }

  /** 'auto' (or anything that isn't a language) follows the system. */
  setLanguage(language: Language | 'auto') {
    this.state.language = isLanguage(language) ? language : undefined;
    this.changed();
  }

  /**
   * Gives each Space favorites of its own, or brings them back into one shared row.
   *
   * Turning it on copies the shared favorites into every Space, so none goes missing: the Space
   * of the window in front keeps the tabs themselves (they may be open), the others get copies
   * at their pinned address. Turning it off gathers every Space's favorites into the shared row,
   * the front Space's first, keeping one tab per address; the others go to the archive, and a
   * window or Space that showed one shows the favorite kept. Returns the tabs that went away,
   * so their pages close.
   */
  setFavoritesPerSpace(perSpace: boolean): string[] {
    const s = this.state;
    if (!!s.favoritesPerSpace === perSpace) return [];
    const active = this.frontSpace;
    const removed: string[] = [];
    // What each Space shows, wherever it says so: its own saved tab, its split, each window's.
    const follow = (space: Space, to: (id: string) => string) => {
      if (space.activeTabId) space.activeTabId = to(space.activeTabId);
      if (space.split) space.split = [to(space.split[0]), to(space.split[1])];
      for (const view of this.views) {
        const shown = view.activeTabs[space.id];
        if (shown) view.activeTabs[space.id] = to(shown);
      }
    };
    if (perSpace) {
      const shared = s.favorites.filter((id) => s.tabs[id]);
      for (const space of s.spaces) {
        if (space === active) {
          space.favorites = [...shared];
          continue;
        }
        const copies = new Map(shared.map((id) => [id, this.copyFavorite(s.tabs[id])]));
        space.favorites = [...copies.values()];
        // A Space showing a shared favorite goes on showing it: its own copy, now.
        follow(space, (id) => copies.get(id) ?? id);
      }
      s.favorites = [];
      s.favoritesPerSpace = true;
    } else {
      const kept = new Map<string, string>();
      const instead = new Map<string, string>();
      const merged: string[] = [];
      for (const space of [active, ...s.spaces.filter((sp) => sp !== active)]) {
        for (const id of space.favorites ?? []) {
          const tab = s.tabs[id];
          if (!tab) continue;
          const address = tab.homeUrl ?? tab.url;
          const keep = kept.get(address);
          if (keep) {
            instead.set(id, keep);
            removed.push(id);
            this.archive(tab);
            delete s.tabs[id];
          } else {
            kept.set(address, id);
            merged.push(id);
          }
        }
        delete space.favorites;
      }
      for (const space of s.spaces) follow(space, (id) => instead.get(id) ?? id);
      s.favorites = merged;
      delete s.favoritesPerSpace;
    }
    this.changed();
    return removed;
  }

  /** The Space of the window in front; with no window, the one the saved state names. */
  private get frontSpace(): Space {
    return this.views[0] ? this.activeSpaceOf(this.views[0]) : (this.state.spaces.find((sp) => sp.id === this.state.activeSpaceId) ?? this.state.spaces[0]);
  }

  setOpenLinksInFlechinha(enabled: boolean) {
    if (typeof enabled === 'boolean') this.state.openLinksInFlechinha = enabled;
    this.changed();
  }

  /** A folder's own icon; an empty one goes back to the folder icon. */
  setFolderEmoji(folderId: string, emoji: string | undefined) {
    const folder = this.findFolder(folderId)?.folder;
    if (!folder) return;
    const first = firstGrapheme(emoji);
    if (first) folder.emoji = first;
    else delete folder.emoji;
    this.changed();
  }

  /** A pinned tab's own icon: an emoji in place of the site's. */
  setTabEmoji(tabId: string, emoji: string | undefined) {
    const tab = this.state.tabs[tabId];
    if (!tab) return;
    const first = firstGrapheme(emoji);
    if (first) tab.emoji = first;
    else delete tab.emoji;
    this.changed();
  }

  /**
   * Arc's "Reset all tabs in this Space": every pinned tab back at its pinned address.
   * Returns the tabs that moved, for the browser to load the address in their open pages.
   */
  resetPinned(spaceId: string): Array<{ tabId: string; url: string }> {
    const space = this.state.spaces.find((s) => s.id === spaceId);
    if (!space) return [];
    const moved: Array<{ tabId: string; url: string }> = [];
    for (const tabId of pinnedTabIds(space.pinned)) {
      const tab = this.state.tabs[tabId];
      if (!tab?.homeUrl || tab.homeUrl === tab.url) continue;
      moved.push({ tabId, url: tab.homeUrl });
      tab.url = tab.homeUrl;
    }
    if (moved.length) this.changed();
    return moved;
  }

  /** Opens whatever hides a tab in the sidebar: its folders, and a folded-away Pinned section. */
  revealTab(tabId: string) {
    const loc = this.locate(tabId);
    if (!loc?.space || loc.zone !== 'pinned') return;
    const open = (nodes: PinnedNode[]): boolean =>
      nodes.some((n) => {
        if (n.kind === 'tab') return n.tabId === tabId;
        if (!open(n.children)) return false;
        n.open = true;
        return true;
      });
    open(loc.space.pinned);
    delete loc.space.pinnedCollapsed;
    this.changed();
  }

  /** Takes one tab out of the archive, matched by when it closed and its address. */
  removeArchived(closedAt: number, url: string): ArchivedTab | undefined {
    const i = this.state.archive.findIndex((a) => a.closedAt === closedAt && a.url === url);
    if (i < 0) return undefined;
    const [item] = this.state.archive.splice(i, 1);
    this.changed();
    return item;
  }

  clearArchive() {
    this.state.archive = [];
    this.changed();
  }

  /** Air Traffic Control's rules, cleaned up: no empty matches, only Spaces that exist. */
  setLinkRules(rules: LinkRule[]) {
    const spaces = new Set(this.state.spaces.map((s) => s.id));
    this.state.linkRules = (Array.isArray(rules) ? rules : [])
      .map((r) => ({ id: String(r?.id || randomUUID()), match: normalizeMatch(String(r?.match ?? '')), spaceId: String(r?.spaceId ?? '') }))
      .filter((r) => r.match && spaces.has(r.spaceId))
      .slice(0, 100);
    this.changed();
  }

  setDrm(prefs: { openInSafari?: boolean; hosts?: string[] | null }) {
    if (typeof prefs.openInSafari === 'boolean') this.state.openDrmInSafari = prefs.openInSafari;
    if (prefs.hosts === null) delete this.state.drmHosts;
    else if (prefs.hosts) this.state.drmHosts = prefs.hosts;
    this.changed();
  }

  setBlockThirdPartyCookies(block: boolean) {
    this.state.blockThirdPartyCookies = !!block;
    this.changed();
  }

  setPrivacy(patch: PrivacySettings) {
    const on = Object.entries(patch ?? {}).filter(([, value]) => typeof value === 'boolean');
    this.state.privacy = { ...this.state.privacy, ...Object.fromEntries(on) };
    this.changed();
  }

  setCleanLinks(enabled: boolean) {
    this.state.cleanLinks = !!enabled;
    this.changed();
  }

  setRefuseCookieBanners(refuse: boolean) {
    this.state.refuseCookieBanners = !!refuse;
    this.changed();
  }

  setCookieBannerExceptions(hosts: string[]) {
    this.state.cookieBannerExceptions = hosts;
    this.changed();
  }

  setPageSearch(on: boolean) {
    this.state.pageSearch = !!on;
    this.changed();
  }

  /** The sidebar's "Running locally" section: shown, collapsed, and the ports it leaves out. */
  setLocalServers(prefs: { show?: boolean; collapsed?: boolean; ignoredPorts?: number[] }) {
    if (typeof prefs.show === 'boolean') this.state.showLocalServers = prefs.show;
    if (typeof prefs.collapsed === 'boolean') this.state.localServersCollapsed = prefs.collapsed;
    if (Array.isArray(prefs.ignoredPorts)) {
      const ports = [...new Set(prefs.ignoredPorts.map(Number).filter((p) => Number.isInteger(p) && p > 0 && p < 65536))];
      this.state.ignoredLocalPorts = ports.sort((a, b) => a - b);
    }
    this.changed();
  }

  setAutoPictureInPicture(enabled: boolean) {
    if (typeof enabled === 'boolean') this.state.autoPictureInPicture = enabled;
    this.changed();
  }

  /** Settings › Subtitles; a preference given as undefined goes back to its default. */
  setSubtitles(prefs: import('./subtitles').SubtitlePrefs) {
    this.state.subtitles = { ...this.state.subtitles, ...prefs };
    this.changed();
  }

  setArchiveAfter(hours: number) {
    this.state.archiveAfterHours = Math.max(0, hours);
    this.changed();
  }

  /** When idle tabs go to sleep, in hours (0: never), and the sites that stay awake. */
  setSleep(prefs: { afterHours?: number; neverSites?: string[] }) {
    if (typeof prefs.afterHours === 'number') this.state.sleepAfterHours = Math.max(0, prefs.afterHours);
    if (Array.isArray(prefs.neverSites)) this.state.neverSleepSites = [...new Set(prefs.neverSites.map(String))].sort();
    this.changed();
  }

  /** `keys`: an accelerator, null for none, or undefined to go back to the default. */
  setKeybinding(id: string, keys: string | null | undefined) {
    const all = (this.state.keybindings ??= {});
    if (keys === undefined) delete all[id];
    else all[id] = keys;
    this.changed();
  }

  resetKeybindings() {
    delete this.state.keybindings;
    this.changed();
  }

  setAdBlock(enabled: boolean) {
    this.state.adBlock = enabled;
    this.changed();
  }

  setWarnUnsafeSites(enabled: boolean) {
    this.state.warnUnsafeSites = enabled;
    this.changed();
  }

  /** Saved without notifying listeners: nothing on screen depends on it. */
  setWindowBounds(bounds: WindowBounds) {
    this.state.window = bounds;
    this.scheduleSave();
  }

  /** Each window has its own; a new window starts as the window in front is. */
  setSidebarVisible(view: WindowView, visible: boolean) {
    view.sidebarVisible = visible;
    this.changed(view);
  }

  /**
   * Arc's Spaces and favourites. Importing again adds only what is new: a Space with the same name
   * takes the tabs and folders it doesn't have yet, and a favourite already there isn't added twice.
   */
  importArc(data: ArcImport) {
    const s = this.state;
    const pristine = this.dropPristineSpace();

    const added: Space[] = [];
    // A Space imported before: same name, and cookies kept apart or not as before (Arc's other
    // profiles can have a Space of the same name). Each takes in one imported Space at most.
    const filled = new Set<Space>();
    for (const imported of data.spaces) {
      const existing = s.spaces.find((sp) => !filled.has(sp) && sp.name === imported.name && !!sp.isolated === !!imported.isolated);
      if (existing) filled.add(existing);
      if (existing) {
        const known = this.spaceUrls(existing);
        this.mergeNodes(existing.pinned, imported.pinned, known);
        for (const t of imported.today) if (!known.has(t.url)) (known.add(t.url), existing.today.push(this.importTab(t, false)));
        continue;
      }
      const n = s.spaces.length;
      added.push({
        id: randomUUID(),
        name: imported.name,
        emoji: imported.emoji ?? SPACE_EMOJIS[n % SPACE_EMOJIS.length],
        color: imported.color ?? SPACE_COLORS[n % SPACE_COLORS.length],
        // Spaces on Arc's default profile shared cookies there (and get the imported ones here).
        ...(imported.isolated ? { isolated: true } : {}),
        pinned: this.importNodes(imported.pinned),
        today: imported.today.map((t) => this.importTab(t, false)),
      });
    }
    s.spaces.push(...added);
    // Arc's favorites are on every Space, so with favorites per Space each imported Space gets
    // them (the Space in front, when the import brought none). One already there isn't added twice.
    const addFavorites = (list: string[]) => {
      const known = new Set(list.map((id) => this.tabUrl(id)));
      for (const fav of data.favorites) if (!known.has(fav.url)) (known.add(fav.url), list.push(this.importTab(fav, true)));
    };
    if (!s.favoritesPerSpace) addFavorites(s.favorites);
    else for (const space of added.length ? added : [this.frontSpace]) addFavorites(this.favoritesList(space));
    if (pristine || !s.spaces.some((sp) => sp.id === s.activeSpaceId)) s.activeSpaceId = s.spaces[0].id;
    if (pristine) for (const view of this.views) view.activeSpaceId = s.activeSpaceId;
    this.changed();
  }

  /** Another browser's bookmarks become the pinned tabs and folders of a new Space named `name`. */
  importBookmarks(name: string, nodes: ImportNode[]): Space {
    const s = this.state;
    // Importing the same browser again fills in its Space rather than making a second one.
    const existing = s.spaces.find((sp) => sp.name === name);
    if (existing) {
      this.mergeNodes(existing.pinned, nodes, this.spaceUrls(existing));
      this.changed();
      return existing;
    }
    const pristine = this.dropPristineSpace();
    const n = s.spaces.length;
    const space: Space = {
      id: randomUUID(),
      name,
      emoji: SPACE_EMOJIS[n % SPACE_EMOJIS.length],
      color: SPACE_COLORS[n % SPACE_COLORS.length],
      pinned: this.importNodes(nodes),
      today: [],
    };
    s.spaces.push(space);
    if (pristine || !s.spaces.some((sp) => sp.id === s.activeSpaceId)) s.activeSpaceId = space.id;
    if (pristine) for (const view of this.views) view.activeSpaceId = s.activeSpaceId;
    this.changed();
    return space;
  }

  /** Takes over another Flecha's whole state (its Spaces, tabs and settings), as if it had been loaded. */
  replaceState(state: BrowserState): boolean {
    if (!state?.spaces?.length || !state.tabs) return false;
    dropBadSnoozed(state);
    // Every window takes the new state up as a session does: its Space and its active tabs.
    const sameTabs = Object.keys(state.tabs).every((id) => this.state.tabs[id]);
    cleanNotes(state);
    // The torrent app and its login are this Flecha's: they aren't in an exported file, and never come from one.
    this.state = { ...state, torrents: this.state.torrents };
    if (!sameTabs) for (const view of this.views) Object.assign(view, { activeSpaceId: state.activeSpaceId, activeTabs: {}, recent: {} });
    this.changed();
    return true;
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    const tabs = Object.fromEntries(
      Object.entries(this.state.tabs).map(([id, { loading, audible, ...tab }]) => [id, tab]),
    );
    this.persistence.save(JSON.stringify({ ...this.state, tabs }, null, 2));
  }

  /** `actor`: the view of the window that did it, which gets its way where two windows want one tab. */
  private changed(actor?: WindowView) {
    for (const space of this.state.spaces) {
      // A split ends as soon as either half leaves the space.
      if (space.split && !space.split.every((id) => this.allTabIds(space).includes(id))) {
        delete space.split;
        delete space.splitMode;
      }
    }
    this.settleViews(actor);
    for (const view of this.views) for (const id of this.visibleTabIds(view)) delete this.state.tabs[id]?.returned;
    this.scheduleSave();
    for (const fn of this.listeners) fn();
  }

  /**
   * Brings every window's view in line with the Spaces and tabs, and with each other: a view
   * points at a Space and at tabs that exist, and no tab is on screen in two windows. The
   * window that acted keeps what it shows, then the others in the order they were last in
   * front. One that loses its tab goes back to the tab it showed before in that Space, or
   * shows none. The saved state then follows the window in front.
   */
  private settleViews(actor?: WindowView) {
    const { spaces, tabs } = this.state;
    const order = actor && this.views.includes(actor) ? [actor, ...this.views.filter((v) => v !== actor)] : this.views;
    const settled: WindowView[] = [];
    for (const view of order) {
      if (!spaces.some((s) => s.id === view.activeSpaceId)) {
        view.activeSpaceId = spaces[0].id;
      }
      for (const [spaceId, tabId] of Object.entries(view.activeTabs)) {
        const space = spaces.find((s) => s.id === spaceId);
        if (!space) delete view.activeTabs[spaceId];
        // A Space whose active tab went elsewhere shows nothing until you pick a tab.
        else if (tabId && !this.allTabIds(space).includes(tabId)) view.activeTabs[spaceId] = null;
        // Another window's own tab now: back in that Space, this window starts afresh.
        else if (tabId && spaceId !== view.activeSpaceId && !this.lists(view, tabId)) delete view.activeTabs[spaceId];
      }
      // A window of its own tabs shows one of them, wherever they are.
      if (view.only) {
        view.only = view.only.filter((id) => tabs[id] && this.locate(id));
        const here = this.activeSpaceOf(view);
        const next = view.only.findLast((id) => this.allTabIds(here).includes(id)) ?? view.only.at(-1);
        const shown = this.activeTabIdIn(view, here);
        if (next && !(shown && view.only.includes(shown))) {
          view.activeSpaceId = this.locate(next)?.space?.id ?? here.id;
          this.setActive(view, this.activeSpaceOf(view), next);
        }
      }
      for (const id of Object.keys(view.recent)) if (!tabs[id]) delete view.recent[id];

      const space = this.activeSpaceOf(view);
      // On screen in the windows that come first, and in those still to come that keep their tab.
      const taken = new Set(settled.flatMap((v) => this.visibleTabIds(v)));
      const elsewhere = new Set(this.views.filter((v) => v !== view).flatMap((v) => shownWith(this.activeSpaceOf(v), v.activeTabs[v.activeSpaceId] ?? undefined)));
      const free = (id: string | undefined) => !!id && this.lists(view, id) && shownWith(space, id).every((shown) => !elsewhere.has(shown));
      const own = view.activeTabs[space.id];
      if (own === undefined) {
        // The window's first time in this Space: the Space's tab, or its most recently used free one.
        const start = space.activeTabId && this.allTabIds(space).includes(space.activeTabId) ? space.activeTabId : undefined;
        const others = [...pinnedTabIds(space.pinned), ...space.today].filter((id) => tabs[id] && free(id)).sort((a, b) => tabs[b].lastActive - tabs[a].lastActive);
        view.activeTabs[space.id] = !start ? null : free(start) ? start : (others[0] ?? null);
      } else if (own && (!this.lists(view, own) || shownWith(space, own).some((id) => taken.has(id)))) {
        const before = this.allTabIds(space)
          .filter((id) => view.recent[id] !== undefined && free(id))
          .sort((a, b) => view.recent[b] - view.recent[a]);
        view.activeTabs[space.id] = before[0] ?? null;
      }
      settled.push(view);
    }

    const front = this.views[0];
    if (!front) {
      for (const space of spaces) if (space.activeTabId && !this.allTabIds(space).includes(space.activeTabId)) space.activeTabId = undefined;
      return;
    }
    this.state.activeSpaceId = front.activeSpaceId;
    this.state.sidebarVisible = front.sidebarVisible;
    for (const space of spaces) {
      // A Space's saved tab is the one on screen in the window that shows the Space, else the
      // one the window in front left there. With neither it keeps the tab it had: it is where
      // a window that comes to the Space for the first time starts.
      const showing = this.views.find((v) => v.activeSpaceId === space.id && v.activeTabs[space.id]);
      const own = (showing ?? front).activeTabs[space.id];
      if (own) space.activeTabId = own;
      else if (space.activeTabId && !this.allTabIds(space).includes(space.activeTabId)) space.activeTabId = undefined;
    }
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 500);
  }

  /** A folder in any Space, with the list it sits in. */
  private findFolder(folderId: string) {
    for (const space of this.state.spaces) {
      const folder = findFolder(space.pinned, folderId);
      if (folder) return { space, folder, parent: findParentList(space.pinned, folderId)! };
    }
    return undefined;
  }

  private placementExists(to: TabPlacement) {
    if (to.zone === 'favorites') return !this.state.favoritesPerSpace || !to.spaceId || this.state.spaces.some((s) => s.id === to.spaceId);
    const space = this.state.spaces.find((s) => s.id === to.spaceId);
    if (!space) return false;
    return to.zone === 'today' || !to.folderId || !!findFolder(space.pinned, to.folderId);
  }

  /** Inserts a tab that is in no list at a placement `placementExists` accepted. */
  private insert(tabId: string, to: TabPlacement) {
    const before = (list: string[]) => {
      const i = to.beforeId ? list.indexOf(to.beforeId) : -1;
      return i < 0 ? list.length : i;
    };
    if (to.zone === 'favorites') {
      const list = this.favoritesList((to.spaceId && this.state.spaces.find((s) => s.id === to.spaceId)) || this.frontSpace);
      return void list.splice(before(list), 0, tabId);
    }
    const space = this.state.spaces.find((s) => s.id === to.spaceId)!;
    if (to.zone === 'today') return void space.today.splice(before(space.today), 0, tabId);
    const list = to.folderId ? findFolder(space.pinned, to.folderId)!.children : space.pinned;
    const i = to.beforeId ? list.findIndex((n) => nodeId(n) === to.beforeId) : -1;
    list.splice(i < 0 ? list.length : i, 0, { kind: 'tab', tabId });
  }

  /** Takes a tab out of favorites and every Space, editing the lists in place. */
  private detachEverywhere(tabId: string) {
    const drop = (list: string[]) => {
      const i = list.indexOf(tabId);
      if (i >= 0) list.splice(i, 1);
    };
    drop(this.state.favorites);
    for (const space of this.state.spaces) {
      if (space.favorites) drop(space.favorites);
      drop(space.today);
      removePinned(space.pinned, tabId);
    }
  }

  private detach(tabId: string, space: Space) {
    this.state.favorites = this.state.favorites.filter((id) => id !== tabId);
    if (space.favorites) space.favorites = space.favorites.filter((id) => id !== tabId);
    space.today = space.today.filter((id) => id !== tabId);
    removePinned(space.pinned, tabId);
  }

  /** A fresh install's single empty Space gives way to imported ones. Returns whether it did. */
  private dropPristineSpace() {
    const s = this.state;
    const pristine = s.spaces.length === 1 && this.allTabIds(s.spaces[0]).length === 0;
    if (pristine) s.spaces = [];
    return pristine;
  }

  /** The list a favorite goes into in `space`: its own when each Space has its own, else the shared one. */
  private favoritesList(space: Space): string[] {
    return this.state.favoritesPerSpace ? (space.favorites ??= []) : this.state.favorites;
  }

  /** Another Space's copy of a favorite: the same site, name and icon, not open yet, at its pinned address. */
  private copyFavorite(tab: TabInfo): string {
    const url = tab.homeUrl ?? tab.url;
    const copy: TabInfo = { id: randomUUID(), url, homeUrl: url, title: tab.title, lastActive: Date.now() };
    if (tab.favicon) copy.favicon = tab.favicon;
    if (tab.customTitle) copy.customTitle = tab.customTitle;
    if (tab.emoji) copy.emoji = tab.emoji;
    this.state.tabs[copy.id] = copy;
    return copy.id;
  }

  private importTab(t: { url: string; title: string }, pinned: boolean) {
    const tab: TabInfo = { id: randomUUID(), url: t.url, title: t.title || t.url, lastActive: Date.now() };
    if (pinned) tab.homeUrl = t.url;
    this.state.tabs[tab.id] = tab;
    return tab.id;
  }

  private importNodes(nodes: ImportNode[]): PinnedNode[] {
    return nodes.map((n) =>
      n.kind === 'tab'
        ? { kind: 'tab', tabId: this.importTab(n, true) }
        : { kind: 'folder', id: randomUUID(), name: n.name, open: false, children: this.importNodes(n.children) },
    );
  }

  /** The address a tab stands for: a pinned tab's home, or where it is. */
  private tabUrl(tabId: string) {
    const tab = this.state.tabs[tabId];
    return tab?.homeUrl ?? tab?.url ?? '';
  }

  /** Every address already in a Space, pinned (folders included) or Today. */
  private spaceUrls(space: Space) {
    return new Set([...pinnedTabIds(space.pinned), ...space.today].map((id) => this.tabUrl(id)));
  }

  /** Adds to `target` the tabs whose address isn't in `known` yet, filling folders of the same name. */
  private mergeNodes(target: PinnedNode[], nodes: ImportNode[], known: Set<string>) {
    for (const n of nodes) {
      if (n.kind === 'tab') {
        if (known.has(n.url)) continue;
        known.add(n.url);
        target.push({ kind: 'tab', tabId: this.importTab(n, true) });
        continue;
      }
      const folder = target.find((t): t is Extract<PinnedNode, { kind: 'folder' }> => t.kind === 'folder' && t.name === n.name);
      if (folder) {
        this.mergeNodes(folder.children, n.children, known);
        continue;
      }
      const children: PinnedNode[] = [];
      this.mergeNodes(children, n.children, known);
      if (children.length) target.push({ kind: 'folder', id: randomUUID(), name: n.name, open: false, children });
    }
  }

  /** Tabs of Today that just went, by id: their page may still say no (comeBack). Never saved. */
  private gone = new Map<string, { tab: TabInfo; space: string; index: number }>();
  private letGo(tab: TabInfo, space: Space, index: number) {
    this.gone.set(tab.id, { tab, space: space.id, index });
    if (this.gone.size > 50) this.gone.delete(this.gone.keys().next().value!);
  }

  /**
   * A closed tab whose page is still there: it asked "Leave site?" and was let stay. Back where it
   * was, and out of the archive. False when there is nothing to put back.
   */
  comeBack(tabId: string): boolean {
    if (this.state.tabs[tabId]) return true;
    const was = this.gone.get(tabId);
    const space = this.state.spaces.find((s) => s.id === was?.space) ?? this.state.spaces.find((s) => s.id === this.state.activeSpaceId);
    if (!was || !space) return false;
    this.gone.delete(tabId);
    this.state.tabs[tabId] = was.tab;
    space.today.splice(Math.min(was.index, space.today.length), 0, tabId);
    const kept = this.state.archive.findIndex((a) => a.url === was.tab.url);
    if (kept >= 0) this.state.archive.splice(kept, 1);
    this.changed();
    return true;
  }

  private archive(tab: Pick<TabInfo, 'url' | 'title'> | undefined) {
    if (!tab || tab.url === 'about:blank') return;
    // Onion sites are in no list of what was opened: not here, nor in the history (connection.ts).
    if (/^https?:\/\/[^/?#]*\.onion\.?(:\d+)?([/?#]|$)/i.test(tab.url)) return;
    this.state.archive.unshift({ url: tab.url, title: tab.title, closedAt: Date.now() });
    this.state.archive.length = Math.min(this.state.archive.length, ARCHIVE_LIMIT);
  }

  private load(): BrowserState | undefined {
    const state = this.persistence.load();
    if (!state?.spaces?.length) return undefined;
    dropBadSnoozed(state);
    return state;
  }

  private initialState(): BrowserState {
    const space: Space = { id: randomUUID(), name: t('Personal'), emoji: '🏠', color: SPACE_COLORS[0], pinned: [], today: [] };
    return { spaces: [space], activeSpaceId: space.id, favorites: [], tabs: {}, archive: [], sidebarVisible: true };
  }
}

/** Characters a note may hold: well over what anyone types, small enough to keep the saved state light. */
export const NOTE_LIMIT = 100_000;

/** A note as it is kept: text with plain line breaks, cut at the limit (never in the middle of an emoji). */
export function clampNote(text: unknown): string {
  if (typeof text !== 'string') return '';
  const plain = text.replace(/\r\n?/g, '\n');
  if (plain.length <= NOTE_LIMIT) return plain;
  const cut = plain.slice(0, NOTE_LIMIT);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** Whether a note says anything: spaces and blank lines don't count. */
export const hasNote = (note: string | undefined) => !!note?.trim();

/** A state from a file or from disk has notes that are text within the limit, or none. */
function cleanNotes(state: BrowserState) {
  for (const space of state.spaces) {
    const note = clampNote(space.note);
    if (note) space.note = note;
    else delete space.note;
  }
}

/** A state file edited by hand can hold anything here, and the browser counts on a list as it starts. */
function dropBadSnoozed(state: BrowserState) {
  if (!Array.isArray(state.snoozed)) delete state.snoozed;
}

/** The favorites `space` shows: its own when each Space has its own (Settings › Tabs), else the shared row. */
export function favoritesOf(state: BrowserState, space: Space): string[] {
  return state.favoritesPerSpace ? (space.favorites ?? []) : state.favorites;
}

/** What a Space has on screen when `tabId` is its active tab: that tab, or both halves of its split. */
function shownWith(space: Space, tabId: string | undefined): string[] {
  if (!tabId) return [];
  return space.split?.includes(tabId) ? [...space.split] : [tabId];
}

export function pinnedTabIds(nodes: PinnedNode[]): string[] {
  return nodes.flatMap((n) => (n.kind === 'tab' ? [n.tabId] : pinnedTabIds(n.children)));
}

/** A rule's address as people type it, without scheme, "www." or a trailing slash: "github.com/anthropics". */
export function normalizeMatch(match: string) {
  return match
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

/** The Space a link goes to under Air Traffic Control: the first rule whose host (or subdomain) and path prefix match. */
export function linkRuleSpace(rules: LinkRule[] | undefined, url: string): string | undefined {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(address.protocol)) return undefined;
  const host = address.hostname.toLowerCase().replace(/^www\./, '');
  const path = plainPath(address.pathname);
  for (const rule of rules ?? []) {
    const slash = rule.match.indexOf('/');
    const ruleHost = plainHost(slash < 0 ? rule.match : rule.match.slice(0, slash));
    const rulePath = slash < 0 ? '' : plainPath(rule.match.slice(slash));
    if (host !== ruleHost && !host.endsWith(`.${ruleHost}`)) continue;
    if (rulePath && path !== rulePath && !path.startsWith(`${rulePath}/`)) continue;
    return rule.spaceId;
  }
  return undefined;
}

export function findFolder(nodes: PinnedNode[], id: string): Extract<PinnedNode, { kind: 'folder' }> | undefined {
  for (const n of nodes) {
    if (n.kind !== 'folder') continue;
    if (n.id === id) return n;
    const inner = findFolder(n.children, id);
    if (inner) return inner;
  }
  return undefined;
}

/** The list holding the tab or folder with this id. */
function findParentList(nodes: PinnedNode[], id: string): PinnedNode[] | undefined {
  for (const n of nodes) {
    if (nodeId(n) === id) return nodes;
    if (n.kind === 'folder') {
      const inner = findParentList(n.children, id);
      if (inner) return inner;
    }
  }
  return undefined;
}

function nodeId(node: PinnedNode) {
  return node.kind === 'tab' ? node.tabId : node.id;
}

function removePinned(nodes: PinnedNode[], tabId: string) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.kind === 'tab' && n.tabId === tabId) nodes.splice(i, 1);
    else if (n.kind === 'folder') removePinned(n.children, tabId);
  }
}
