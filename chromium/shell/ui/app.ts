import { locale, t, tMessage, tn, translateCommand } from '../../shared/i18n';
import { devSuggestions } from './devCommands.js';
import { ICONS, type IconName } from './icons.js';
import { setupOnboarding } from './onboarding.js';
import { SPACE_COLORS, SPACE_EMOJIS } from './spaceChoices.js';
import { shownSpaceColor } from '../lib/spaceTint';
import { wearGlass } from './glass';
import { monochromeIcon } from './spaceIcons.js';
import { SpaceSwipe } from './spaceSwipe.js';
import { deviceTyped } from '../../shared/tailnet';
import { setupTorrents } from './torrents.js';
import { webAddress } from '../lib/url';
import { finder, firstGrapheme, fold, initial, readableHost, readableUrl } from '../../shared/unicode.ts';
import { addressField } from './addressField.js';
import { SIDEBAR_SLIDE_MS } from '../lib/sidebarSlide';
import { NotePad, continueList, findLinks, mapCaret, parseNote, toggleBox } from '../lib/notes';
import { boostMatches } from '../lib/boostFiles';
import { isDevUrl, showsErrorBadge } from '../lib/consoleBadge';
import { linkToCopy } from '../lib/cleanLink';
import { darkFor } from '../lib/darkMode';
import { momentLabel, snoozeChoices } from '../lib/snooze';
import { IS_MAC, IS_WINDOWS } from '../lib/shortcuts';
import { KEY_TIPS } from '../lib/signInForms';
import { copyStatus } from '../lib/siteCopyStatus';
import type { DownloadInfo, DropTarget, ExtensionsView, FlechaApi, HistoryEntry, PaletteMode, PeekState, PinnedNode, Space, TabInfo, UiState, AgentFolder, SignInKind } from '../../shared/types';

declare global {
  interface Window {
    flecha: FlechaApi;
  }
}

const api = window.flecha;
document.documentElement.classList.toggle('windows', IS_WINDOWS);
// What the stylesheet writes itself (styles.css).
document.documentElement.style.setProperty('--pin-hint', JSON.stringify(t('Drag tabs here to pin them')));
document.documentElement.style.setProperty('--split-hint', JSON.stringify(t('+ Split')));
/** Where this page is shown: the Electron window (unset), or the Chromium build's side panel or new tab page. */
const surface = document.documentElement.dataset.surface as 'panel' | 'newtab' | undefined;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const DRAG_TYPE = 'application/x-flecha-tab';
/** A pinned folder being dragged (its id); it lands among the pinned tabs only. */
const FOLDER_DRAG_TYPE = 'application/x-flecha-folder';
/** A Space's icon being dragged along the switcher (its id), to reorder the Spaces. */
const SPACE_DRAG = 'application/x-flecha-space';

let state: UiState | undefined;

// ---- tiny DOM helper --------------------------------------------------------

type Props = Record<string, unknown> & { class?: string };
function h(tag: string, props: Props = {}, ...children: Array<Node | string | null | undefined>) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key === 'class') el.className = String(value);
    // Native tooltips look out of place; `title` feeds Flecha's own tooltip instead.
    else if (key === 'title') el.dataset.tip = String(value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) if (child != null) el.append(child);
  return el;
}

function svg(path: string) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', '0 0 16 16');
  el.innerHTML = `<path d="${path}"/>`;
  return el;
}

function icon(name: IconName) {
  return svg(ICONS[name]);
}

// Static markup marks icons as <i data-icon="name">; swap them for the shared SVGs.
for (const el of document.querySelectorAll<HTMLElement>('i[data-icon]')) el.replaceWith(icon(el.dataset.icon as IconName));

function host(url: string) {
  try {
    // Flecha's own pages (Boosts, in the Chromium build) are named, not shown as an extension id.
    if (url.startsWith(location.origin + '/') && location.protocol === 'chrome-extension:') return 'Flecha';
    return readableHost(new URL(url).host.replace(/^www\./, ''));
  } catch {
    return url;
  }
}

/** A stable colour per site, so placeholder icons are told apart at a glance. */
function hueFor(text: string) {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

function favicon(tab: TabInfo) {
  if (tab.emoji) return h('span', { class: 'favicon tab-emoji' }, tab.emoji);
  const site = host(tab.url);
  const letter = () =>
    h('span', { class: 'favicon letter', style: `--hue: ${hueFor(site)}` }, initial(site, { letters: true }));
  let hostname = '';
  try {
    hostname = new URL(tab.url).hostname;
  } catch {
    // Not a web page.
  }
  // The page's own icon once it has loaded, else the icon Flecha fetched for the site.
  const cached = state?.faviconUrl ? state.faviconUrl.replace('%s', encodeURIComponent(tab.url)) : `favicon://${hostname}`;
  const src = tab.favicon || (state?.faviconHosts.includes(hostname) ? cached : state?.faviconUrls?.[hostname]);
  if (!src) return letter();
  const img = h('img', { class: 'favicon', src, draggable: 'false' }) as HTMLImageElement;
  img.onerror = () => img.replaceWith(letter());
  return img;
}

// ---- rendering ----------------------------------------------------------------

/**
 * Hiding the docked sidebar (⌘S) slides it out before the page area takes its room, and
 * showing it slides it back in; flechaApi.ts holds the page area for the same time.
 */
let shownSidebarMode: UiState['sidebarMode'] | undefined;
let sidebarSlide: ReturnType<typeof setTimeout> | undefined;
function showSidebarMode(mode: UiState['sidebarMode']) {
  if (mode === shownSidebarMode) return;
  const from = shownSidebarMode;
  shownSidebarMode = mode;
  const sidebar = $('sidebar');
  clearTimeout(sidebarSlide);
  sidebar.classList.remove('zen-leaving', 'zen-entering');
  const animate = from !== undefined && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (animate && from === 'docked' && mode === 'hidden') {
    sidebar.classList.add('zen-leaving');
    sidebarSlide = setTimeout(() => {
      sidebar.classList.remove('zen-leaving');
      document.body.dataset.sidebar = shownSidebarMode;
    }, SIDEBAR_SLIDE_MS);
    return;
  }
  document.body.dataset.sidebar = mode;
  if (animate && from === 'hidden' && mode === 'docked') {
    sidebar.classList.add('zen-entering');
    sidebarSlide = setTimeout(() => sidebar.classList.remove('zen-entering'), SIDEBAR_SLIDE_MS);
  }
}

/** The active Space and the Spaces' order the row last scrolled for (revealActiveSpace). */
let revealedSpaceId: string | undefined;

function render(s: UiState) {
  state = s;
  const space = s.spaces.find((sp) => sp.id === s.activeSpaceId) ?? s.spaces[0];
  const active = space.activeTabId ? s.tabs[space.activeTabId] : undefined;
  document.documentElement.style.setProperty('--space-color', s.tint);
  wearGlass(s, s.tint);

  ($('btn-back') as HTMLButtonElement).disabled = !s.nav.canGoBack;
  ($('btn-forward') as HTMLButtonElement).disabled = !s.nav.canGoForward;

  showSidebarMode(s.sidebarMode);
  if (s.sidebarMode !== 'floating') $('sidebar').classList.remove('peek-leaving');
  // Shortcuts can be changed in Settings; key caps and tooltips show the current ones.
  for (const el of document.querySelectorAll<HTMLElement>('[data-shortcut]')) {
    const keys = s.shortcuts[el.dataset.shortcut!] ?? '';
    if (el.tagName === 'KBD') {
      el.textContent = keys;
      el.hidden = !keys;
      if (el.parentElement?.parentElement?.classList.contains('empty-hints')) el.parentElement.hidden = !keys;
    } else if (keys) el.dataset.kbd = keys;
    else delete el.dataset.kbd;
  }
  const toggle = $('btn-sidebar');
  toggle.dataset.tip = t(s.sidebarMode === 'floating' ? 'Keep sidebar open' : 'Hide sidebar');
  renderUrlbar(s, active);
  // In the Chromium build the sidebar and the new tab page are separate pages: the sidebar
  // never draws the empty state, the new tab page always does.
  renderEmptyState(s, space, surface === 'newtab' || (!active && surface !== 'panel'));

  $('favorites').classList.toggle('compact', !!s.compactFavorites);
  // The Space's own favorites when each Space has its own, else the row every Space shares.
  $('favorites').replaceChildren(
    ...(s.favoritesPerSpace ? (space.favorites ?? []) : s.favorites)
      .map((id) => s.tabs[id])
      .filter(Boolean)
      .map((tab) => {
        const el = h('button', { class: `fav${tab.id === space.activeTabId ? ' active' : ''}${s.asleep.includes(tab.id) ? ' asleep' : ''}`, title: tabTitle(tab) }, favicon(tab));
        wireTab(el, tab, { zone: 'favorites', beforeTabId: tab.id });
        el.addEventListener('dblclick', () => api.goHome(tab.id));
        return el;
      }),
  );

  renderLocalServers(s);
  renderAgent(s);
  renderConnection(s);
  renderMedia(s);
  renderSubtitles(s);

  const title = $('space-title');
  if (title.contentEditable !== 'true') title.textContent = space.name;
  $('space-emoji').replaceChildren(...(space.emoji ? [spaceIcon(space.emoji)] : []));
  $('space-emoji').hidden = !space.emoji;
  title.dataset.spaceId = space.id;
  $('space-isolated').hidden = !space.isolated;
  $('space-tailscale').hidden = !s.tailscale?.space;

  arrangeSidebar(s);
  renderPinnedHeader(space);

  // Re-rendering would throw away a tab or folder name being typed in place.
  if (!document.querySelector('#scroll [contenteditable="true"]')) {
    $('pinned').replaceChildren(...space.pinned.map((node) => renderNode(node, space, undefined)));
    $('today').replaceChildren(...todayRows(s, space));
    $('agent-folders').replaceChildren(...(s.agentFolders ?? []).map((folder) => agentFolder(folder, s, space)));
  }

  $('spaces').replaceChildren(
    ...s.spaces.map((sp, i) => {
      // ⌃1…⌃9 go by this order, so each Space says which one is its own.
      const keys = i < 9 && s.shortcuts.selectSpace ? s.shortcuts.selectSpace.replace(/1$/, String(i + 1)) : '';
      const dot: HTMLElement = h(
        'button',
        {
          class: `space-dot${sp.id === space.id ? ' active' : ''}${sp.today.some((id) => s.tabs[id]?.returned) ? ' returned' : ''}`,
          title: keys ? `${sp.name}  ${keys}` : sp.name,
          onclick: () => api.switchSpace(sp.id),
          oncontextmenu: (e: Event) => {
            e.preventDefault();
            api.spaceMenu(sp.id);
          },
        },
        sp.emoji ? h('span', { class: 'space-emoji' }, spaceIcon(sp.emoji)) : h('span', { class: 'space-initial' }, initial(sp.name)),
      );
      return reorderable(dot, SPACE_DRAG, sp.id, api.moveSpace);
    }),
  );
  // Switching Space or reordering them: the active one comes into view, clear of the fade.
  const revealKey = `${space.id} ${s.spaces.map((sp) => sp.id).join(' ')}`;
  if (revealKey !== revealedSpaceId) {
    revealedSpaceId = revealKey;
    revealActiveSpace();
  }
  markMoreSpaces();

  if (!palette.hidden) updatePalette();
  if (!spaceEditor.hidden) renderSpaceEditor();
  if (!sitePanel.hidden) renderSitePanel();
}

/** What a blank Space offers: search, the sites you go back to most, and your dev servers. */
let topSitesFetched = 0;
let topSites: HistoryEntry[] = [];
function renderEmptyState(s: UiState, space: Space, show: boolean) {
  const empty = $('empty-state');
  const wasHidden = empty.hidden;
  empty.hidden = !show;
  if (!show) return;
  const hour = new Date().getHours();
  $('empty-title').textContent = t(hour < 5 ? 'Up late?' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening');
  $('empty-space').replaceChildren(h('span', { class: 'empty-space-emoji' }, ...(space.emoji ? [spaceIcon(space.emoji)] : [])), h('span', {}, space.name));
  // History changes as you browse, so the tiles are fetched each time the page becomes empty.
  if (wasHidden || Date.now() - topSitesFetched > 60_000) {
    topSitesFetched = Date.now();
    api.topSites().then((sites) => {
      topSites = sites;
      if (state) render(state);
    });
  }
  // Drawn on every update so icons appear as they are fetched.
  $('empty-top').hidden = !topSites.length;
  $('empty-top-sites').replaceChildren(
        ...topSites.map((site) =>
          h(
            'button',
            { class: 'top-site', title: readableUrl(site.url), onclick: () => api.newTab(site.url) },
            h('span', { class: 'top-site-icon' }, favicon({ id: '', url: site.url, title: '', lastActive: 0 })),
            h('span', { class: 'top-site-name' }, siteName(site)),
          ),
        ),
  );
  $('empty-local').hidden = !s.localServers.length;
  $('empty-local-list').replaceChildren(
    ...s.localServers.map((server) =>
      h(
        'button',
        { class: 'local-chip', title: server.url, onclick: () => api.newTab(server.url) },
        h('span', { class: 'live-dot' }),
        h('span', {}, server.name),
        h('span', { class: 'port' }, `:${server.port}`),
      ),
    ),
  );
}

/** A short name for a tile: the site's own name from its title when it has one, else the host. */
function siteName(entry: HistoryEntry) {
  const full = host(entry.url);
  const site = full.replace(/\.(com|org|net|io|dev|app|co)(\.[a-z]{2})?$/, '');
  const parts = entry.title.split(/\s+[-|–—·:]\s+/).map((p) => p.trim()).filter(Boolean);
  const named = parts.find((p) => p.length <= 18 && p.toLowerCase().replace(/\s/g, '').includes(site.split('.').pop()!.toLowerCase()));
  // A bare domain reads as a name ("X", "Figma"); hosts with ports stay as they are.
  return named ?? (site === full ? site : initial(site) + site.slice(firstGrapheme(site)?.length));
}

/** Host, a padlock or code icon for the kind of connection, and the environment badge. */
function renderUrlbar(s: UiState, active: TabInfo | undefined) {
  const url = active && active.url !== 'about:blank' ? active.url : undefined;
  let kind: IconName = 'search';
  if (url) kind = isDevUrl(url) ? 'code' : url.startsWith('https:') ? 'lock' : url.startsWith('http:') ? 'unlocked' : 'globe';
  $('urlbar-icon').replaceChildren(icon(kind));
  $('urlbar-icon').className = url?.startsWith('http:') && !isDevUrl(url) ? 'insecure' : '';
  $('urlbar-text').textContent = url ? host(url) : t('Search or enter URL');
  $('urlbar').classList.toggle('empty', !url);
  // A sign-in or sign-up form on the page brings the key.
  const signIn = active && s.signIn[active.id];
  $('btn-password').hidden = !signIn;
  if (!signIn || active.id !== appleNoticeTab) appleNotice.hidden = true;
  $('btn-password').dataset.tip = signIn ? KEY_TIPS[signIn] : '';
  $('urlbar-env').replaceChildren(
    ...(s.environment ? [h('span', { class: `env-badge ${s.environment.tone}`, title: t('{name} · {keys} to switch', { name: s.environment.name, keys: s.shortcuts.nextEnvironment }) }, s.environment.label)] : []),
  );
}

/** Shows when a coding agent is connected and what it is doing right now. */
function renderAgent(s: UiState) {
  const status = $('agent-status');
  status.hidden = !s.agent?.connected;
  status.classList.toggle('busy', !!s.agent?.busy);
  const action = tMessage(s.agent?.action ?? '');
  $('agent-status-text').textContent = !s.agent?.busy ? t('Agent connected') : s.agent.name ? t('{name} is {action}', { name: s.agent.name, action }) : t('Agent is {action}', { action });
}

/**
 * The tabs each session of a coding agent used here, in a folder of its own: those it opened,
 * which are in no other list, then yours, which stay where they are.
 */
function agentFolder(folder: AgentFolder, s: UiState, space: Space) {
  const header = h(
    'button',
    {
      class: 'row folder-row',
      title: folder.place,
      'aria-expanded': String(!folder.collapsed),
      onclick: () => api.toggleAgentFolder(folder.id),
      oncontextmenu: (e: Event) => {
        e.preventDefault();
        keepPeek();
        api.agentFolderMenu(folder.id);
      },
    },
    h('span', { class: 'row-icon folder-icon' }, icon(folder.blocked ? 'block' : 'sparkle')),
    h('span', { class: 'title' }, folder.title),
    h(
      'span',
      {
        class: 'agent-block',
        title: folder.blocked ? 'Unblock this session' : 'Block this session',
        onclick: (e: Event) => {
          e.stopPropagation();
          api.blockAgent(folder.id, !folder.blocked);
          showFlash(folder.blocked ? 'Unblocked' : 'Session blocked. Only a new token, in Settings, shuts out every agent');
        },
      },
      icon(folder.blocked ? 'unlocked' : 'block'),
    ),
    h('span', { class: 'chevron' }, icon('chevron')),
  );
  const used = folder.used.map((id) => {
    const tab = s.tabs[id];
    return (
      tab &&
      h(
        'button',
        {
          class: `row agent-used${s.agent?.busy && s.agent.tabId === id ? ' agent-driving' : ''}`,
          title: 'Your tab, which it used',
          onclick: () => api.activate(id),
          oncontextmenu: (e: Event) => {
            e.preventDefault();
            keepPeek();
            api.tabMenu(id);
          },
        },
        favicon(tab),
        h('span', { class: 'title' }, tabTitle(tab)),
      )
    );
  });
  const own = folder.own.map((id) => s.tabs[id] && tabRow(s.tabs[id], space, { zone: 'today', beforeTabId: id }));
  return h(
    'div',
    { class: `folder agent-folder${folder.collapsed ? '' : ' open'}${folder.busy ? ' busy' : ''}${folder.blocked ? ' blocked' : ''}` },
    header,
    h('div', { class: 'folder-children' }, ...own, ...used),
  );
}

/** The way this window's pages go, how it is doing, and what can be done about it. */
function renderConnection(s: UiState) {
  const card = $('connection');
  const c = s.connection;
  card.hidden = !c;
  if (!c) return;
  card.classList.toggle('starting', c.state === 'starting');
  card.classList.toggle('down', c.state === 'down');
  $('connection-open').hidden = c.kind === 'direct';
  $('connection-name').textContent = c.privateWindow && c.kind === 'tor' ? 'Tor window' : c.name;
  $('connection-state').textContent =
    c.state === 'ready' ? 'Connected' : c.state === 'down' ? 'Not connected' : c.progress === undefined ? 'Connecting…' : `Connecting… ${c.progress}%`;
  $('connection-text').textContent =
    c.state === 'down'
      ? `${(c.message ?? '').replace(/([^.!?])$/, '$1.')}${c.shut ? '' : ' Pages wait; nothing goes out another way.'}`.trim()
      : c.state === 'ready' && c.message
        ? `${c.message}.`
        : c.privateWindow && c.kind === 'tor'
          ? 'Hides your address, but sites can still recognize Flecha. For real risk, use Tor Browser.'
          : '';
  const actions: Array<[string, () => void]> = [];
  if (c.onionVersion) actions.push(['Open Onion Version', () => api.openOnionVersion()]);
  if (c.shut) actions.push(['Open a Private Window', () => api.newPrivateWindow()]);
  else if (c.state === 'down') actions.push(['Try Again', () => api.retryConnection()]);
  if (c.state === 'ready' && c.kind === 'tor') actions.push(['New Circuit', () => api.newCircuit()], ['New Identity', () => api.newIdentity()]);
  // Kept while nothing changed: drawn again under the pointer, a button misses its click.
  const box = $('connection-actions');
  const key = actions.map(([label]) => label).join();
  if (box.dataset.shown === key) return;
  box.dataset.shown = key;
  const tips: Record<string, string> = {
    'New Circuit': 'Another way through Tor for this site',
    'New Identity': c.privateWindow ? 'Close this window and start over in a new one' : 'Another way through Tor for every site',
    'Open Onion Version': 'This site is also on Tor',
    'Open a Private Window': 'It goes through the same connection and keeps nothing',
  };
  box.replaceChildren(...actions.map(([label, run]) => h('button', { class: 'text-button', type: 'button', title: tips[label], onclick: run }, label)));
}
$('connection-open').addEventListener('click', () => api.openSettings('connection'));

/** Dev servers on this machine; clicking one goes to its tab, or opens one. */
function renderLocalServers(s: UiState) {
  const collapsed = !!s.localServersCollapsed;
  $('local-servers').hidden = !s.localServers.length || s.showLocalServers === false;
  $('local-servers-header').classList.toggle('collapsed', collapsed);
  $('local-server-list').hidden = collapsed;
  $('local-server-list').replaceChildren(
    ...s.localServers.map((server) => {
      const open = Object.values(s.tabs).find((t) => originOf(t.url) === originOf(server.url));
      return h(
        'button',
        {
          class: `row local-server${open ? ' open' : ''}`,
          title: server.url,
          onclick: () => (open ? api.activate(open.id) : api.newTab(server.url)),
        },
        h('span', { class: 'live-dot' }),
        h('span', { class: 'title' }, server.name),
        h('span', { class: 'port' }, `:${server.port}`),
        h(
          'span',
          {
            class: 'local-server-hide',
            role: 'button',
            title: t('Hide :{port} (Settings › Tabs can show it again)', { port: server.port }),
            onclick: (e: MouseEvent) => {
              e.stopPropagation();
              api.ignoreLocalPort(server.port);
            },
          },
          icon('close'),
        ),
      );
    }),
  );
}

function originOf(url: string) {
  try {
    // localhost and 127.0.0.1 are the same server.
    return new URL(url).origin.replace('127.0.0.1', 'localhost');
  } catch {
    return url;
  }
}

/** Settings › Appearance: where the Space's name goes, and whether Pinned and Today have titles. */
function arrangeSidebar(s: UiState) {
  const header = $('space-header');
  const favorites = $('favorites');
  const first = !!s.spaceNameFirst;
  // Moving a node drops its focus and hover, so only when it's in the wrong place.
  if (first !== (header.nextElementSibling === favorites)) {
    if (first) favorites.before(header);
    else $('scroll').before(header);
  }
  // Without titles, the Space's name takes over the Pinned header's controls.
  const folds = s.sectionTitles === false;
  $('sidebar').classList.toggle('untitled', folds);
  const home = folds ? header : $('pinned-header');
  if ($('btn-new-folder').parentElement !== home) home.append($('btn-toggle-pinned'), $('pinned-badge'), $('btn-new-folder'));
}

/** The Pinned header folds its section away, per Space, and shows how many it hides. */
function renderPinnedHeader(space: Space) {
  const collapsed = !!space.pinnedCollapsed;
  $('pinned-header').classList.toggle('collapsed', collapsed);
  $('space-header').classList.toggle('collapsed', collapsed);
  $('btn-toggle-pinned').setAttribute('aria-expanded', String(!collapsed));
  $('pinned').classList.toggle('collapsed', collapsed);
  const badge = $('pinned-badge');
  badge.textContent = String(space.pinned.length);
  badge.hidden = !collapsed || !space.pinned.length;
}

/** Folder ids from before the Pinned header's New Folder button, so the new one can be spotted. */
let foldersBeforeNew: Set<string> | undefined;

function folderIds(nodes: PinnedNode[], ids = new Set<string>()): Set<string> {
  for (const node of nodes) if (node.kind === 'folder') ids.add(node.id), folderIds(node.children, ids);
  return ids;
}

function renderNode(node: PinnedNode, space: Space, folderId: string | undefined): HTMLElement {
  if (node.kind === 'tab') {
    const tab = state!.tabs[node.tabId];
    return tab ? tabRow(tab, space, { zone: 'pinned', folderId, beforeTabId: tab.id }) : h('span');
  }
  const name = h('span', { class: 'title folder-name' }, node.name);
  // The folder the Pinned header's button just made: name it right away.
  if (foldersBeforeNew && !foldersBeforeNew.has(node.id)) {
    foldersBeforeNew = undefined;
    queueMicrotask(() => editInline(name, node.name, (value) => api.renameFolder(node.id, value)));
  }
  const header = h(
    'button',
    {
      class: 'row folder-row',
      draggable: 'true',
      'data-folder-id': node.id,
      onclick: () => api.toggleFolder(node.id),
      oncontextmenu: (e: Event) => {
        e.preventDefault();
        keepPeek();
        api.folderMenu(node.id);
      },
      ondblclick: (e: Event) => {
        e.stopPropagation();
        editInline(name, node.name, (value) => api.renameFolder(node.id, value));
      },
    },
    h('span', { class: 'row-icon folder-icon' }, node.emoji ? h('span', { class: 'folder-emoji' }, node.emoji) : icon(node.open ? 'folderOpen' : 'folder')),
    name,
    h('span', { class: 'chevron' }, icon('chevron')),
  );
  acceptFolderDrops(header, node, folderId);
  header.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    keepPeek();
    e.dataTransfer!.setData(FOLDER_DRAG_TYPE, node.id);
    e.dataTransfer!.effectAllowed = 'move';
  });
  header.addEventListener('dragend', clearDropMarks);
  return h(
    'div',
    { class: `folder${node.open ? ' open' : ''}`, 'data-node-id': node.id },
    header,
    h('div', { class: 'folder-children' }, ...node.children.map((child) => renderNode(child, space, node.id))),
  );
}

/** Today's tabs, with the two halves of a split drawn together as one row, as in Arc. */
function todayRows(s: UiState, space: Space): HTMLElement[] {
  const pair = space.split && space.split.every((id) => space.today.includes(id) && s.tabs[id]) ? space.split : undefined;
  const rows: HTMLElement[] = [];
  let pairDrawn = false;
  const inFolders = new Set(s.agentFolders?.flatMap((folder) => folder.own));
  for (const id of space.today) {
    const tab = s.tabs[id];
    if (!tab || inFolders.has(id)) continue;
    // The row sits where whichever half comes first in the list is; the other half is skipped.
    if (pair && pair.includes(id)) {
      if (pairDrawn) continue;
      pairDrawn = true;
      const [left, right] = pair.map((pid) => s.tabs[pid]);
      const showing = !!space.activeTabId && pair.includes(space.activeTabId);
      rows.push(
        h(
          'div',
          { class: `split-row${showing ? ' showing' : ''}`, title: t(space.splitMode === 'responsive' ? 'Responsive view' : 'Split view') },
          tabRow(left, space, { zone: 'today', beforeTabId: left.id }),
          tabRow(right, space, { zone: 'today', beforeTabId: right.id }),
        ),
      );
      continue;
    }
    rows.push(tabRow(tab, space, { zone: 'today', beforeTabId: tab.id }));
  }
  return rows;
}

function tabRow(tab: TabInfo, space: Space, target: DropTarget) {
  const close = h(
    'span',
    {
      class: 'close',
      title: t(target.zone === 'today' ? 'Close tab' : 'Unload tab'),
      onclick: (e: Event) => {
        e.stopPropagation();
        api.close(tab.id);
      },
    },
    icon('close'),
  );
  const inSplit = !!space.split?.includes(tab.id) && !!space.activeTabId && space.split.includes(space.activeTabId);
  const row = h(
    'button',
    {
      class: `row${tab.id === space.activeTabId ? ' active' : ''}${inSplit ? ' in-split' : ''}${tab.loading ? ' loading' : ''}${state?.asleep.includes(tab.id) && !tab.returned ? ' asleep' : ''}${
        state?.agent?.busy && state.agent.tabId === tab.id ? ' agent-driving' : ''
      }`,
    },
    favicon(tab),
    h('span', { class: 'title' }, tabTitle(tab)),
    tab.audible || tab.muted
      ? h(
          'span',
          {
            class: `audio-mark${tab.muted ? ' muted' : ''}`,
            title: t(tab.muted ? 'Unmute' : 'Mute'),
            onclick: (e: Event) => {
              e.stopPropagation();
              api.toggleMute(tab.id);
            },
          },
          icon(tab.muted ? 'muted' : 'volume'),
        )
      : null,
    tab.returned ? h('span', { class: 'returned-mark', title: 'Back from snooze' }, icon('clock')) : null,
    errorBadge(tab),
    isBoosted(tab.url) ? h('span', { class: 'boost-mark', title: t('Boosted: your script or styles for this site run here') }, icon('zap')) : null,
    state?.tailscale?.tabs.includes(tab.id) ? h('span', { class: 'tailscale-mark', title: t('Your Tailscale network opens in this tab, until you close it') }, icon('network')) : null,
    tab.device === 'mobile'
      ? h('span', { class: 'device-badge', title: t('Phone-sized mirror') }, icon('phone'))
      : h('span', { class: 'split-badge', title: t('In split view') }, icon('columns')),
    close,
  );
  wireTab(row, tab, target);
  return row;
}

/** Red count of console errors, only on pages you're developing (local URLs, less the hosts Settings hides). */
function errorBadge(tab: TabInfo) {
  const count = state?.consoleErrors[tab.id];
  if (!count || !showsErrorBadge(tab.url, state?.consoleBadgeHiddenHosts)) return null;
  return h(
    'span',
    {
      class: 'error-badge',
      title: tn('{n} console error · click to open the Console', '{n} console errors · click to open the Console', count),
      onclick: (e: Event) => {
        e.stopPropagation();
        api.showConsole(tab.id);
      },
    },
    count > 99 ? '99+' : String(count),
  );
}

function isBoosted(url: string) {
  try {
    const { hostname } = new URL(url);
    return !!state?.boostedHosts.some((h) => h !== 'all' && (hostname === h || hostname.endsWith(`.${h}`)));
  } catch {
    return false;
  }
}

function tabTitle(tab: TabInfo) {
  // A blank tab has no title of its own: Flecha names it (background.ts addTab).
  return tab.customTitle || (tab.url === 'about:blank' ? t(tab.title) : tab.title) || host(tab.url);
}

/** The system's emoji picker, which takes typing in any text field; Linux has no common key for one. */
const EMOJI_HINT = IS_MAC || IS_WINDOWS ? t('Type an emoji, or press {keys} to pick one', { keys: IS_MAC ? `⌃⌘${t('Space')}` : 'Win+.' }) : t('Type an emoji');

/** Inline rename of a tab row, started from the tab's context menu. */
function renameTab(tabId: string) {
  // "Change Icon…" on a folder: type an emoji, or pick one with ⌃⌘Space.
  if (tabId.startsWith('icon:')) {
    const folderId = tabId.slice(5);
    const slot = document.querySelector<HTMLElement>(`.row[data-folder-id="${CSS.escape(folderId)}"] .folder-icon`);
    if (!slot) return;
    slot.replaceChildren();
    slot.classList.add('folder-emoji');
    showFlash(EMOJI_HINT);
    return editInline(slot, '', (emoji) => api.setFolderEmoji(folderId, emoji));
  }
  // "Change Icon…" on a pinned tab: the same, in place of the site's icon.
  if (tabId.startsWith('tabicon:')) {
    const id = tabId.slice(8);
    const current = document.querySelector<HTMLElement>(`.row[data-tab-id="${CSS.escape(id)}"] .favicon`);
    if (!current) return;
    const slot = h('span', { class: 'favicon tab-emoji' }) as HTMLElement;
    current.replaceWith(slot);
    showFlash(EMOJI_HINT);
    return editInline(slot, '', (emoji) => api.setTabEmoji(id, emoji));
  }
  const folderName = document.querySelector<HTMLElement>(`.row[data-folder-id="${CSS.escape(tabId)}"] .folder-name`);
  if (folderName) return editInline(folderName, folderName.textContent ?? '', (name) => api.renameFolder(tabId, name));
  const row = document.querySelector<HTMLElement>(`.row[data-tab-id="${CSS.escape(tabId)}"] .title`);
  const tab = state?.tabs[tabId];
  if (!row || !tab) return;
  editInline(row, tabTitle(tab), (title) => api.renameTab(tabId, title));
}

let activeDraggedTabId: string | undefined;

function wireTab(el: HTMLElement, tab: TabInfo, target: DropTarget) {
  el.dataset.tabId = tab.id;
  el.draggable = true;
  el.classList.toggle('selected', selectedTabIds.has(tab.id));
  el.addEventListener('click', (e) => {
    // ⌘-click picks tabs one by one, ⇧-click a run of them; ⌘⇧C then copies all their links.
    if (e.metaKey || e.ctrlKey) return toggleTabSelection(tab.id);
    if (e.shiftKey) return selectTabRange(tab.id);
    clearTabSelection();
    api.activate(tab.id);
  });
  el.addEventListener('auxclick', (e) => e.button === 1 && api.close(tab.id));
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    keepPeek();
    api.tabMenu(tab.id);
  });
  el.addEventListener('dragstart', (e) => {
    activeDraggedTabId = tab.id;
    keepPeek();
    e.dataTransfer!.setData(DRAG_TYPE, tab.id);
    e.dataTransfer!.effectAllowed = 'move';
    $('favorites').classList.add('show-empty');
    showSplitDrop(tab.id);
  });
  el.addEventListener('dragend', (e) => {
    activeDraggedTabId = undefined;
    $('favorites').classList.remove('show-empty');
    hideSplitDrop();
    clearDropMarks();
    if (e.dataTransfer?.dropEffect === 'none' && outsideWindow(e)) tearOffUnlessEscaped(tab.id, e.screenX, e.screenY);
  });
  acceptTabDrops(el, tab, target);
}

const outsideWindow = (e: DragEvent) =>
  e.screenX < window.screenX || e.screenX >= window.screenX + window.outerWidth || e.screenY < window.screenY || e.screenY >= window.screenY + window.outerHeight;

/**
 * Esc ends a drag just as letting go outside does, and the page isn't told which it was. What
 * it does get is the key coming up again (or repeating) right after, so it waits for that.
 */
function tearOffUnlessEscaped(tabId: string, x: number, y: number) {
  const stop = new AbortController();
  const timer = setTimeout(() => {
    stop.abort();
    api.tearOff(tabId, x, y);
  }, 300);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    clearTimeout(timer);
    stop.abort();
  };
  for (const type of ['keyup', 'keydown'] as const) window.addEventListener(type, onKey, { capture: true, signal: stop.signal });
}

/** Drag over: drop marks off, and a peeking sidebar slides away unless the pointer is on it. */
function clearDropMarks() {
  for (const item of document.querySelectorAll<HTMLElement>('.drop-before, .drop-after, .drop-split-left, .drop-split-right, .drag-over')) {
    item.classList.remove('drop-before', 'drop-after', 'drop-split-left', 'drop-split-right', 'drag-over');
  }
  if (document.body.dataset.sidebar === 'floating') {
    const hovering = peekSidebar.matches(':hover') || peekEdge.matches(':hover');
    if (!hovering) leavePeek();
  }
}

// ---- selecting several tabs -------------------------------------------------------

const selectedTabIds = new Set<string>();
let selectionAnchor: string | undefined;

/** The sidebar's tabs, top to bottom (favorites, pinned, today). */
function sidebarTabIds() {
  return [...document.querySelectorAll<HTMLElement>('#sidebar [data-tab-id]')].map((el) => el.dataset.tabId!);
}

function syncTabSelection() {
  for (const el of document.querySelectorAll<HTMLElement>('#sidebar [data-tab-id]')) el.classList.toggle('selected', selectedTabIds.has(el.dataset.tabId!));
  api.setTabSelection(sidebarTabIds().filter((id) => selectedTabIds.has(id)));
}

function toggleTabSelection(id: string) {
  // The tab you're on counts as picked, so ⌘-clicking a second one selects two.
  const active = activeSpace()?.activeTabId;
  if (!selectedTabIds.size && active && active !== id) selectedTabIds.add(active);
  if (selectedTabIds.has(id)) selectedTabIds.delete(id);
  else selectedTabIds.add(id);
  selectionAnchor = id;
  syncTabSelection();
}

function selectTabRange(id: string) {
  const ids = sidebarTabIds();
  const from = ids.indexOf(selectionAnchor ?? activeSpace()?.activeTabId ?? id);
  const to = ids.indexOf(id);
  if (from < 0 || to < 0) return toggleTabSelection(id);
  selectedTabIds.clear();
  for (const tabId of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) selectedTabIds.add(tabId);
  syncTabSelection();
}

function clearTabSelection() {
  selectionAnchor = undefined;
  if (!selectedTabIds.size) return;
  selectedTabIds.clear();
  syncTabSelection();
}

document.addEventListener('keydown', (e) => e.key === 'Escape' && clearTabSelection());

function acceptTabDrops(el: HTMLElement, tab: TabInfo, target: DropTarget) {
  const clearHover = () => el.classList.remove('drop-before', 'drop-after', 'drop-split-left', 'drop-split-right', 'drag-over');
  // A folder can go before or after a pinned tab, never next to a favorite or a Today tab.
  const takesFolders = target.zone === 'pinned';

  el.addEventListener('dragover', (e) => {
    const types = e.dataTransfer?.types ?? [];
    const folder = types.includes(FOLDER_DRAG_TYPE);
    if (folder ? !takesFolders : !types.includes(DRAG_TYPE)) return;
    if (activeDraggedTabId === tab.id) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = el.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    clearHover();
    // Favorites sit in a grid and only reorder, left and right, as in Arc: their tiles are too
    // small for a middle that splits. Folders only reorder too.
    const isFavorite = el.classList.contains('fav');
    if (isFavorite || folder) el.classList.add((isFavorite ? relX : relY) < 0.5 ? 'drop-before' : 'drop-after');
    // Rows reorder from their outer thirds; dropping onto the middle of a tab splits with it, as in Arc.
    else if (relY < 0.3) el.classList.add('drop-before');
    else if (relY > 0.7) el.classList.add('drop-after');
    else el.classList.add(relX < 0.5 ? 'drop-split-left' : 'drop-split-right');
    e.dataTransfer!.dropEffect = 'move';
  });

  el.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && el.contains(e.relatedTarget as Node)) return;
    clearHover();
  });

  el.addEventListener('drop', (e) => {
    const folderId = takesFolders ? e.dataTransfer?.getData(FOLDER_DRAG_TYPE) : undefined;
    const id = e.dataTransfer?.getData(DRAG_TYPE);
    if (!folderId && (!id || id === tab.id)) return;
    e.preventDefault();
    e.stopPropagation();

    const isSplitLeft = el.classList.contains('drop-split-left');
    const isSplitRight = el.classList.contains('drop-split-right');
    const isAfter = el.classList.contains('drop-after');
    clearHover();
    hideSplitDrop();
    // After this row is before whatever comes next in its list: a tab, or a folder.
    const next = el.nextElementSibling as HTMLElement | null;
    const beforeTabId = isAfter ? (next?.dataset.tabId ?? next?.dataset.nodeId) : tab.id;

    if (folderId) {
      api.moveFolder(folderId, { folderId: target.zone === 'pinned' ? target.folderId : undefined, beforeId: beforeTabId });
    } else if (isSplitLeft) {
      api.splitWith(id!, 'left', tab.id);
    } else if (isSplitRight) {
      api.splitWith(id!, 'right', tab.id);
    } else {
      api.moveTab(id!, { ...target, beforeTabId });
    }
  });
}

/**
 * An icon in a row that is dragged along it to change the order: the Spaces in the switcher,
 * the extensions. The row shows the new order while the drag is on: the icon, dimmed, takes
 * the place of whichever other it is dragged onto, so nothing has to mark the spot
 * under the pointer, where the dragged picture would cover it. Let go over the row and `move`
 * gets the icon it now stands before, or none for last; let go elsewhere and it goes back.
 */
let reordering: { id: string; type: string; row: HTMLElement; next: Element | null; dropped: boolean } | undefined;

/** The dragged icon as it is in the row now: a new state may have drawn the row again. */
const reorderedIcon = () => reordering?.row.querySelector<HTMLElement>(`[data-reorder-id="${CSS.escape(reordering.id)}"]`) ?? undefined;

function reorderOver(e: DragEvent) {
  if (!reordering || !e.dataTransfer?.types.includes(reordering.type)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const icon = reorderedIcon();
  const over = (e.target as Element | null)?.closest<HTMLElement>('[data-reorder-id]');
  if (!icon) return;
  icon.classList.add('reordering');
  if (!over || over === icon || over.parentElement !== reordering.row) return;
  // The whole of another icon takes it: it goes to that icon's place, which moves over to
  // where it came from, and then it is under the pointer itself.
  const after = !!(icon.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING);
  over[after ? 'after' : 'before'](icon);
}

function reorderDrop(e: DragEvent) {
  if (!reordering || !e.dataTransfer?.types.includes(reordering.type)) return;
  e.preventDefault();
  reordering.dropped = true;
}

/**
 * The picture that follows the pointer: the icon, faint, so the row shows through it. The
 * browser takes it from an element on the page, so a copy lies over the icon for one frame;
 * the faintness is on the copy inside, since the element handed over is drawn at full strength.
 */
function dragGhost(el: HTMLElement, e: DragEvent) {
  const box = el.getBoundingClientRect();
  const copy = el.cloneNode(true) as HTMLElement;
  copy.style.opacity = '0.6';
  const style = getComputedStyle(el);
  const holder = h('div', { style: `position: fixed; left: ${box.left}px; top: ${box.top}px; width: ${box.width}px; height: ${box.height}px; pointer-events: none; color: ${style.color}; font-size: ${style.fontSize};` }, copy);
  document.body.append(holder);
  e.dataTransfer!.setDragImage(holder, e.clientX - box.left, e.clientY - box.top);
  requestAnimationFrame(() => holder.remove());
}

function reorderable(el: HTMLElement, type: string, id: string, move: (id: string, beforeId?: string) => void): HTMLElement {
  el.draggable = true;
  el.dataset.reorderId = id;
  el.addEventListener('dragstart', (e) => {
    const row = el.parentElement;
    if (!row) return;
    reordering = { id, type, row, next: el.nextElementSibling, dropped: false };
    keepPeek();
    e.dataTransfer!.setData(type, id);
    e.dataTransfer!.effectAllowed = 'move';
    dragGhost(el, e);
    row.addEventListener('dragover', reorderOver);
    row.addEventListener('drop', reorderDrop);
  });
  el.addEventListener('dragend', () => {
    const drag = reordering;
    if (!drag) return;
    const icon = reorderedIcon();
    reordering = undefined;
    drag.row.removeEventListener('dragover', reorderOver);
    drag.row.removeEventListener('drop', reorderDrop);
    icon?.classList.remove('reordering');
    if (!icon) return;
    const before = (icon.nextElementSibling as HTMLElement | null)?.dataset.reorderId;
    if (drag.dropped) {
      if (before !== (drag.next as HTMLElement | null)?.dataset.reorderId) move(id, before);
    }
    // Not dropped on the row: back where it was, if the row still has what stood after it.
    else if (!drag.next) drag.row.append(icon);
    else if (drag.next.parentElement === drag.row) drag.next.before(icon);
  });
  return el;
}

/**
 * A folder's row takes tabs and folders: dropped on its top part they go before it, anywhere
 * else into it (a folder never into itself or its own subfolders; the store refuses that).
 */
function acceptFolderDrops(el: HTMLElement, node: Extract<PinnedNode, { kind: 'folder' }>, parentId: string | undefined) {
  const clearHover = () => el.classList.remove('drop-before', 'drag-over');
  el.addEventListener('dragover', (e) => {
    const types = e.dataTransfer?.types ?? [];
    if (!types.includes(DRAG_TYPE) && !types.includes(FOLDER_DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = el.getBoundingClientRect();
    clearHover();
    el.classList.add((e.clientY - rect.top) / rect.height < 0.3 ? 'drop-before' : 'drag-over');
    e.dataTransfer!.dropEffect = 'move';
  });
  el.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && el.contains(e.relatedTarget as Node)) return;
    clearHover();
  });
  el.addEventListener('drop', (e) => {
    const folderId = e.dataTransfer?.getData(FOLDER_DRAG_TYPE);
    const tabId = e.dataTransfer?.getData(DRAG_TYPE);
    if (!folderId && !tabId) return;
    e.preventDefault();
    e.stopPropagation();
    const before = el.classList.contains('drop-before');
    clearHover();
    hideSplitDrop();
    const place = before ? { folderId: parentId, beforeId: node.id } : { folderId: node.id };
    if (folderId) {
      if (folderId !== node.id) api.moveFolder(folderId, place);
    } else api.moveTab(tabId!, { zone: 'pinned', folderId: place.folderId, beforeTabId: place.beforeId });
  });
}

function acceptDrops(el: HTMLElement, target: DropTarget, hoverClass = 'drag-over') {
  // Folders only land among the pinned tabs.
  const accepts = (types: readonly string[]) => types.includes(DRAG_TYPE) || (target.zone === 'pinned' && types.includes(FOLDER_DRAG_TYPE));
  el.addEventListener('dragover', (e) => {
    if (!accepts(e.dataTransfer?.types ?? [])) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.add(hoverClass);
  });
  el.addEventListener('dragleave', () => el.classList.remove(hoverClass));
  el.addEventListener('drop', (e) => {
    el.classList.remove(hoverClass);
    const folderId = target.zone === 'pinned' ? e.dataTransfer?.getData(FOLDER_DRAG_TYPE) : undefined;
    const id = e.dataTransfer?.getData(DRAG_TYPE);
    if (!folderId && !id) return;
    e.preventDefault();
    e.stopPropagation();
    if (folderId) api.moveFolder(folderId, {});
    else api.moveTab(id!, target);
  });
}

function editInline(el: HTMLElement, current: string, commit: (value: string) => void) {
  el.contentEditable = 'true';
  el.textContent = current;
  el.focus();
  document.getSelection()?.selectAllChildren(el);
  const finish = (save: boolean) => {
    el.removeEventListener('keydown', onKey);
    el.removeEventListener('blur', onBlur);
    el.contentEditable = 'false';
    const value = el.textContent?.trim() ?? '';
    if (save && value && value !== current) commit(value);
    else if (state) render(state);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter') e.preventDefault(), finish(true);
    if (e.key === 'Escape') finish(false);
  };
  const onBlur = () => finish(true);
  el.addEventListener('keydown', onKey);
  el.addEventListener('blur', onBlur);
}

// ---- site panel (the sliders button in the address bar) ------------------------------

const sitePanel = $('site-panel');
const SITE_PERMISSIONS: Array<[string, string]> = [
  ['geolocation', 'Location'],
  ['media', 'Camera & microphone'],
  ['notifications', 'Notifications'],
  ['clipboard-read', 'Clipboard'],
];

function activeTab() {
  const space = state?.spaces.find((s) => s.id === state!.activeSpaceId);
  return space?.activeTabId ? state?.tabs[space.activeTabId] : undefined;
}

function toggleSitePanel(open = sitePanel.hidden) {
  sitePanel.hidden = !open || !activeTab();
  if (!sitePanel.hidden) {
    spaceEditor.hidden = true;
    downloadsPanel.hidden = true;
    renderSitePanel();
  }
}

function renderSitePanel() {
  const tab = activeTab();
  if (!tab || !state) return toggleSitePanel(false);
  let origin = '';
  try {
    origin = new URL(tab.url).origin;
  } catch {
    // Not a web page.
  }
  $('site-favicon').replaceChildren(favicon(tab));
  $('site-host').textContent = host(tab.url);
  $('site-security').textContent = isDevUrl(tab.url)
    ? t('Local development server')
    : tab.url.startsWith('https:')
      ? t('Connection is secure')
      : tab.url.startsWith('http:')
        ? t('Connection is not secure')
        : t('Not a web page');
  $('site-security').className = tab.url.startsWith('http:') && !isDevUrl(tab.url) ? 'insecure' : '';

  const saved = state.sitePermissions?.[origin] ?? {};
  $('site-permissions').replaceChildren(
    ...SITE_PERMISSIONS.map(([permission, label]) => {
      const select = h('select', { class: 'mini-select', 'aria-label': t(label) }) as HTMLSelectElement;
      select.append(new Option(t('Ask'), 'ask'), new Option(t('Allow'), 'allow'), new Option(t('Block'), 'block'));
      select.value = saved[permission] ?? 'ask';
      select.addEventListener('change', () => api.setSitePermission(origin, permission, select.value as 'allow' | 'block' | 'ask'));
      return h('label', { class: 'site-row' }, h('span', {}, t(label)), select);
    }),
  );
  // Only while Settings has cookie banners refused: whether this site's are left to you.
  const cookies: HTMLElement[] = [];
  if (state.refuseCookieBanners && origin.startsWith('http')) {
    const select = h('select', { class: 'mini-select', 'aria-label': 'Cookie banners' }) as HTMLSelectElement;
    select.append(new Option('Refuse', 'refuse'), new Option('Leave', 'leave'));
    select.value = state.cookieBannerExceptions?.some((exempt) => boostMatches(tab.url, exempt)) ? 'leave' : 'refuse';
    select.addEventListener('change', () => api.leaveCookieBanners(tab.url, select.value === 'leave'));
    cookies.push(h('label', { class: 'site-row' }, h('span', {}, 'Cookie banners'), select));
    if (select.value === 'refuse' && state.cookieBannersLeft.includes(tab.id)) {
      cookies.push(h('p', { class: 'site-note' }, 'This site forgets the refusal and keeps asking, so Flecha stopped answering it in this tab.'));
    }
  }
  $('site-cookies').replaceChildren(...cookies);
  $('site-dark').setAttribute('aria-pressed', String(darkFor(state, tab.url)));
  $('zoom-reset').textContent = `${state.nav.zoom}%`;
  for (const id of ['site-copy', 'site-shot', 'site-reader', 'site-dark', 'site-boost', 'site-devtools', 'site-clear', 'zoom-in', 'zoom-out', 'zoom-reset']) {
    ($(id) as HTMLButtonElement).disabled = !origin;
  }
}

// ---- extensions ---------------------------------------------------------------

const EXTENSION_DRAG = 'application/x-flecha-extension';
const pageHasExtensions = 'frame' in document.documentElement.dataset && !('incognito' in document.documentElement.dataset);
let extensions: ExtensionsView = { items: [], collapsed: false };

/** Opens beside the sidebar, level with the button, as a toolbar button's popup hangs under it. */
function openExtension(button: HTMLElement, id: string, name: string) {
  const row = button.getBoundingClientRect();
  const anchor = { x: Math.round($('sidebar').getBoundingClientRect().right) + 6, y: Math.round(row.top), width: 1, height: Math.round(row.height) };
  toggleSitePanel(false);
  api.openExtension(id, name, anchor);
}

function extensionButton(extension: ExtensionsView['items'][number]): HTMLElement {
  const letter = () => h('span', { class: 'favicon letter', style: `--hue: ${hueFor(extension.name)}` }, initial(extension.name));
  const image = extension.icon ? (h('img', { src: extension.icon, draggable: 'false', alt: '' }) as HTMLImageElement) : letter();
  if (image instanceof HTMLImageElement) image.onerror = () => image.replaceWith(letter());
  const button: HTMLElement = h(
    'button',
    {
      class: 'extension',
      title: extension.name,
      onclick: () => openExtension(button, extension.id, extension.name),
      oncontextmenu: (e: Event) => {
        e.preventDefault();
        api.extensionMenu(extension.id);
      },
    },
    image,
  );
  return reorderable(button, EXTENSION_DRAG, extension.id, api.moveExtension);
}

function renderExtensions() {
  $('site-extensions').hidden = !pageHasExtensions;
  $('site-extension-list').replaceChildren(
    ...extensions.items.map(extensionButton),
    h('button', { class: 'extension', title: t('Add extensions'), onclick: () => (toggleSitePanel(false), api.newTab('https://chromewebstore.google.com/')) }, icon('plus')),
  );
  const pinned = extensions.items.filter((extension) => extension.pinned);
  $('extensions').hidden = !pageHasExtensions || !pinned.length;
  $('extensions').classList.toggle('collapsed', extensions.collapsed);
  $('extension-pins').replaceChildren(...pinned.map(extensionButton));
  $('extension-pins').hidden = extensions.collapsed;
}

api.onExtensions((view) => {
  extensions = view;
  renderExtensions();
});
renderExtensions();
$('btn-extensions-toggle').onclick = () => api.setExtensionsCollapsed(!extensions.collapsed);
$('btn-more-extensions').onclick = () => toggleSitePanel();

$('btn-site').onclick = () => toggleSitePanel();
$('btn-password').onclick = () => {
  const kind = state?.signIn[activeTab()?.id ?? ''];
  if (kind === 'code') api.pasteCode();
  else if (kind === 'new') api.suggestPassword();
  else api.fillPassword();
};
$('btn-password').oncontextmenu = (e) => {
  e.preventDefault();
  api.passwordMenu();
};
$('btn-copy-link').onclick = () => {
  const tab = activeTab();
  if (tab) api.copyText(linkToCopy(tab.url, state?.cleanLinks));
};
$('site-copy').onclick = () => {
  const tab = activeTab();
  if (tab) api.copyText(linkToCopy(tab.url, state?.cleanLinks));
  toggleSitePanel(false);
};
$('site-shot').onclick = () => {
  toggleSitePanel(false);
  api.capturePage();
};
$('site-reader').onclick = () => {
  toggleSitePanel(false);
  api.toggleReader();
};
$('site-dark').onclick = () => api.toggleDarkSite();
$('site-boost').onclick = () => {
  toggleSitePanel(false);
  api.editBoost('script');
};
$('site-devtools').onclick = () => {
  toggleSitePanel(false);
  api.openDevTools();
};
$('site-clear').onclick = () => {
  const tab = activeTab();
  if (tab) api.clearSiteData(new URL(tab.url).origin);
  toggleSitePanel(false);
};
$('zoom-in').onclick = () => api.zoom(1);
$('zoom-out').onclick = () => api.zoom(-1);
$('zoom-reset').onclick = () => api.zoom(0);
document.addEventListener('mousedown', (e) => {
  const target = e.target as Element;
  // An extension's context menu opens over the panel, which stays open behind it.
  if (target.closest?.('.shell-menu-layer')) return;
  if (!sitePanel.hidden && !sitePanel.contains(target) && !$('btn-site').contains(target)) toggleSitePanel(false);
});
document.addEventListener('keydown', (e) => e.key === 'Escape' && !sitePanel.hidden && toggleSitePanel(false));
// A row of Spaces wider than the footer scrolls: the Space you switch to comes into view,
// a mouse wheel scrolls it sideways, and data-more fades the edge that has more.
function revealActiveSpace() {
  const row = $('spaces');
  const dot = row.querySelector<HTMLElement>('.space-dot.active');
  if (!dot) return;
  const r = row.getBoundingClientRect();
  const d = dot.getBoundingClientRect();
  // 20px: the fade at an edge that has more (styles.css #spaces[data-more]).
  if (d.left < r.left + 20) row.scrollLeft -= r.left + 20 - d.left;
  else if (d.right > r.right - 20) row.scrollLeft += d.right - (r.right - 20);
}
function markMoreSpaces() {
  const row = $('spaces');
  const start = row.scrollLeft > 1;
  const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
  if (start || end) row.dataset.more = start && end ? 'both' : start ? 'start' : 'end';
  else delete row.dataset.more;
}
$('spaces').addEventListener('scroll', markMoreSpaces, { passive: true });
$('spaces').addEventListener(
  'wheel',
  (e) => {
    const row = e.currentTarget as HTMLElement;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || row.scrollWidth <= row.clientWidth) return;
    e.preventDefault();
    row.scrollLeft += e.deltaY;
  },
  { passive: false },
);
new ResizeObserver(markMoreSpaces).observe($('spaces'));

// Scrolling sideways over the sidebar (a trackpad swipe, a mouse's thumb wheel) changes
// Space, one per swipe (spaceSwipe.ts says how a swipe ends).
const spaceSwipe = new SpaceSwipe();
$('sidebar').addEventListener(
  'wheel',
  (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || !state) return;
    e.preventDefault();
    const step = spaceSwipe.feed(e.deltaX, e.timeStamp);
    if (!step) return;
    const spaces = state.spaces;
    const i = spaces.findIndex((sp) => sp.id === state!.activeSpaceId);
    const next = spaces[i + step];
    if (next) api.switchSpace(next.id);
  },
  { passive: false },
);

// A click on the page takes the focus from the sidebar's page: that closes the panel too.
window.addEventListener('blur', () => !sitePanel.hidden && toggleSitePanel(false));

// Confirmations ("Link copied") replace the address for a moment.
let flashTimer: number | undefined;
/** Translated here, so a message needs no t() where it is written. */
function showFlash(message: string) {
  const wrap = $('urlbar-wrap');
  wrap.dataset.flash = tMessage(message);
  wrap.classList.add('flashing');
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => wrap.classList.remove('flashing'), 1400);
}
api.onFlash(showFlash);

// ---- Reveal Tab in Sidebar ----------------------------------------------------------------
// The background opens its folders first; the row exists once that state has drawn.

api.onRevealTab((tabId) => {
  requestAnimationFrame(() => {
    const row = document.querySelector<HTMLElement>(`#sidebar [data-tab-id="${CSS.escape(tabId)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    row.classList.remove('revealed');
    void row.offsetWidth;
    row.classList.add('revealed');
  });
});

// ---- the media card: a tab playing sound while you're on another ---------------------------

function renderMedia(s: UiState) {
  const card = $('media-card');
  const tab = s.media ? s.tabs[s.media.tabId] : undefined;
  const onScreen = s.spaces.some((sp) => sp.id === s.activeSpaceId && sp.activeTabId === s.media?.tabId);
  card.hidden = !tab || onScreen;
  if (!tab || card.hidden) return;
  card.classList.toggle('paused', !s.media!.playing);
  $('media-icon').replaceChildren(favicon(tab));
  $('media-title').textContent = tabTitle(tab);
  const toggle = $('media-toggle');
  toggle.dataset.tip = t(s.media!.playing ? 'Pause' : 'Play');
  toggle.replaceChildren(icon(s.media!.playing ? 'pause' : 'play'));
  $('media-subtitles').hidden = !s.subtitles?.ready || !s.media!.playing || s.subtitling?.tabId === tab.id;
}
$('media-subtitles').addEventListener('click', () => state?.media && api.liveSubtitles(state.media.tabId));
$('media-open').addEventListener('click', () => state?.media && api.activate(state.media.tabId));
$('media-toggle').addEventListener('click', () => state?.media && api.mediaControl(state.media.tabId, 'toggle'));
$('media-dismiss').addEventListener('click', () => state?.media && api.mediaControl(state.media.tabId, 'dismiss'));

// ---- the subtitles card: offered while the tab on screen plays, then what became of them -----

/** Tabs whose offer was closed. */
const noSubtitles = new Set<string>();
const languageNames = new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' });
const ACTION_NAMES = { anyway: 'Make Anyway', live: 'Live Subtitles', file: 'Make Subtitles', settings: 'Open Settings' };

function renderSubtitles(s: UiState) {
  const now = s.subtitling;
  const playing = activeTab();
  const offered = !now && !!s.subtitles?.ready && !!playing?.audible && !noSubtitles.has(playing.id);
  const note = now?.note;
  $('subtitles-note').hidden = !note;
  if (note) {
    $('subtitles-note-title').textContent = note.title;
    $('subtitles-note-text').textContent = note.names?.length ? `${note.names.join(', ')}. ${note.text}` : note.text;
    $('subtitles-note-action').hidden = !note.action;
    if (note.action) $('subtitles-note-action').textContent = ACTION_NAMES[note.action];
  }
  const card = $('subtitles-card');
  card.hidden = !offered && (!now || now.phase === 'ask' || (now.phase === 'problem' && !now.words));
  if (card.hidden) return;
  card.classList.toggle('listening', now?.phase === 'live');
  const language = now?.translate ? 'en' : now?.language;
  const percent = now?.progress === undefined ? '' : ` ${Math.round(now.progress * 100)}%`;
  const said = !now
    ? 'Live Subtitles'
    : now.phase === 'starting'
      ? 'Starting subtitles…'
      : now.phase === 'live'
        ? `Live subtitles${language ? ` · ${languageNames.of(language)}` : ''}`
        : now.phase === 'making'
          ? `Making subtitles…${percent}`
          : 'Subtitles ready to save';
  $('subtitles-title').textContent = said;
  $('subtitles-open').dataset.tip = now ? 'Go to tab' : 'Write down what is said, on this computer';
  $('subtitles-save').hidden = !now?.words;
  $('subtitles-stop').dataset.tip = !now ? 'Hide' : now.phase === 'making' ? 'Cancel' : now.phase === 'done' || now.phase === 'problem' ? 'Close' : 'Stop';
  const bar = $('subtitles-bar');
  bar.hidden = now?.phase !== 'making';
  (bar.firstElementChild as HTMLElement).style.width = `${Math.round((now?.progress ?? 0) * 100)}%`;
}
$('subtitles-open').addEventListener('click', () => (state?.subtitling ? api.activate(state.subtitling.tabId) : api.liveSubtitles()));
$('subtitles-save').addEventListener('click', () => api.subtitlesMenu());
$('subtitles-stop').addEventListener('click', () => {
  if (state?.subtitling) return api.stopSubtitles();
  const tab = activeTab();
  if (tab) noSubtitles.add(tab.id);
  if (state) renderSubtitles(state);
});
$('subtitles-note-dismiss').addEventListener('click', () => api.stopSubtitles());
$('subtitles-note-action').addEventListener('click', () => state?.subtitling?.note?.action && api.subtitlesAction(state.subtitling.note.action));

// ---- sites that need DRM ----------------------------------------------------------------

let drmUrl = '';
api.onDrmSite(({ site, url }) => {
  drmUrl = url;
  $('drm-notice-text').textContent = t('{site} plays only with Widevine DRM, which Flecha doesn’t include (it needs a paid certification). Watch it in Safari instead.', { site });
  $('drm-notice').hidden = false;
});
$('drm-dismiss').onclick = () => ($('drm-notice').hidden = true);
$('drm-safari').onclick = () => {
  $('drm-notice').hidden = true;
  api.openInSafari(drmUrl);
};

// ---- Apple Passwords ----------------------------------------------------------------------

/** Until you're done with it: another page, or the page once filled. */
const appleNotice = $('apple-notice');
let appleNoticeTab: string | undefined;
api.onApplePasswords(() => {
  appleNoticeTab = activeTab()?.id;
  appleNotice.hidden = false;
});
$('apple-dismiss').onclick = () => (appleNotice.hidden = true);
$('apple-open').onclick = () => {
  appleNotice.hidden = true;
  api.openApplePasswords();
};

// ---- graphics acceleration off ------------------------------------------------------------

const graphicsRestart = $<HTMLButtonElement>('graphics-restart');
api.onGraphicsOff(({ still, canRestart, windowsReopen }) => {
  $('graphics-notice-title').textContent = still ? 'Graphics acceleration is still off' : 'Graphics acceleration is off';
  $('graphics-notice-text').textContent = still
    ? 'Flecha restarted, but 3D, maps and some effects are still missing. Restarting your computer may bring them back.'
    : `It stopped responding several times, so 3D, maps and some effects are missing on every site. ${canRestart ? 'Restart Flecha' : 'Quit Flecha and open it again'} to get them back.`;
  // Another restart wouldn't help; and before one, what it costs.
  graphicsRestart.hidden = still || !canRestart;
  $('graphics-notice-lost').hidden = graphicsRestart.hidden;
  $('graphics-notice-lost').textContent = windowsReopen
    ? 'Your windows and tabs come back. Incognito windows, Flechinhas and text typed in a page don’t.'
    : 'Your tabs stay in the sidebar, but only one window opens again. Incognito windows, Flechinhas and text typed in a page are lost.';
  $('graphics-notice').hidden = false;
});
$('graphics-dismiss').onclick = () => ($('graphics-notice').hidden = true);
graphicsRestart.onclick = async () => {
  graphicsRestart.disabled = true;
  graphicsRestart.textContent = 'Restarting…';
  const problem = await api.restartFlecha().catch(() => 'failed' as const);
  // Still here.
  $('graphics-notice-text').textContent =
    problem === 'held' ? 'Flecha didn’t restart: a page or a download is keeping it open. Answer its question, then try again.' : 'Flecha couldn’t restart itself. Quit it and open it again.';
  graphicsRestart.disabled = false;
  graphicsRestart.textContent = 'Restart Flecha';
  graphicsRestart.hidden = $('graphics-notice-lost').hidden = problem === 'failed';
};

// ---- Space editor -------------------------------------------------------------------

const spaceEditor = $('space-editor');
const spaceName = $<HTMLInputElement>('space-name');
let editingSpace: string | undefined;

function openSpaceEditor(spaceId: string) {
  editingSpace = spaceId;
  downloadsPanel.hidden = true;
  spaceEditor.hidden = false;
  renderSpaceEditor();
  spaceName.focus();
  spaceName.select();
}

function closeSpaceEditor() {
  editingSpace = undefined;
  spaceEditor.hidden = true;
}

/** A Space's icon: its emoji, or with Monochrome Space icons on, the line icon that stands for it. */
function spaceIcon(emoji: string): Node | string {
  const d = state?.monochromeIcons ? monochromeIcon(emoji) : undefined;
  if (!d) return emoji;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'space-icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function renderSpaceEditor() {
  const space = state?.spaces.find((s) => s.id === editingSpace);
  if (!space) return closeSpaceEditor();
  if (document.activeElement !== spaceName) spaceName.value = space.name;
  $('space-emojis').replaceChildren(
    h('button', { class: `emoji${space.emoji ? '' : ' selected'}`, title: t('No icon'), onclick: () => api.updateSpace(space.id, { emoji: '' }) }, icon('close')),
    ...SPACE_EMOJIS.map((emoji) =>
      h('button', { class: `emoji${space.emoji === emoji ? ' selected' : ''}`, onclick: () => api.updateSpace(space.id, { emoji }) }, spaceIcon(emoji)),
    ),
  );
  // The custom swatch and its input stay in place across renders: each colour picked re-renders
  // the editor, and replacing the input closed its colour picker at the first click, with no
  // chance to drag across it.
  const colors = $('space-colors');
  let customSwatch = colors.querySelector<HTMLLabelElement>('label.custom');
  if (!customSwatch) {
    const input = h('input', { type: 'color', value: space.color, title: t('Custom colour') }) as HTMLInputElement;
    input.addEventListener('input', () => editingSpace && api.updateSpace(editingSpace, { color: input.value }));
    customSwatch = h('label', { title: t('Custom colour') }, input) as HTMLLabelElement;
    colors.append(customSwatch);
  }
  customSwatch.className = `swatch custom${SPACE_COLORS.includes(space.color) ? '' : ' selected'}`;
  customSwatch.style.setProperty('--swatch', shownSpaceColor(space.color));
  const customInput = customSwatch.querySelector('input')!;
  // Not while its picker is open: the colour on its way back could be an older one of this drag.
  if (document.activeElement !== customInput && customInput.value !== space.color) customInput.value = space.color;
  for (const swatch of colors.querySelectorAll('button.swatch')) swatch.remove();
  customSwatch.before(
    ...SPACE_COLORS.map((color) =>
      h('button', {
        class: `swatch${space.color === color ? ' selected' : ''}`,
        style: `--swatch: ${shownSpaceColor(color)}`,
        title: color,
        onclick: () => api.updateSpace(space.id, { color }),
      }),
    ),
  );
  $<HTMLInputElement>('space-isolated-toggle').checked = !!space.isolated;
  $<HTMLButtonElement>('space-delete').disabled = state!.spaces.length < 2;
}

spaceName.addEventListener('input', () => editingSpace && spaceName.value.trim() && api.updateSpace(editingSpace, { name: spaceName.value }));
spaceName.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === 'Escape') && closeSpaceEditor());
$('space-isolated-toggle').addEventListener('change', (e) => {
  if (editingSpace) api.setSpaceIsolated(editingSpace, (e.target as HTMLInputElement).checked);
});
$('space-delete').onclick = () => {
  if (!editingSpace) return;
  api.deleteSpace(editingSpace);
  closeSpaceEditor();
};
$('space-done').onclick = closeSpaceEditor;
document.addEventListener('mousedown', (e) => {
  const target = e.target as Node;
  if (!spaceEditor.hidden && !spaceEditor.contains(target) && !$('space-header').contains(target)) closeSpaceEditor();
});
document.addEventListener('keydown', (e) => e.key === 'Escape' && !spaceEditor.hidden && closeSpaceEditor());

// ---- command bar ----------------------------------------------------------------

interface PaletteItem {
  group: PaletteGroup;
  /** An icon name, a tab (its favicon) or a URL (that site's icon). */
  icon: IconName | TabInfo | string;
  label: string;
  sub: string;
  /** A keyboard shortcut for the same command, shown on the right. */
  hint?: string;
  run: () => void;
  /** Shown under the results while this item is selected, e.g. a decoded JWT. */
  detail?: string;
  /** "Search my history for…": the last item, and the bar stays open for what it finds. */
  lookup?: boolean;
}

const palette = $('palette');
const paletteInput = $<HTMLInputElement>('palette-input');
const paletteAddress = addressField(paletteInput);
const paletteList = $('palette-results');
let paletteMode: PaletteMode = 'new-tab';
let paletteItems: PaletteItem[] = [];
let selected = 0;

function openPalette(mode: PaletteMode) {
  paletteMode = mode;
  palette.hidden = false;
  const space = state?.spaces.find((s) => s.id === state!.activeSpaceId);
  const active = space?.activeTabId ? state?.tabs[space.activeTabId] : undefined;
  paletteAddress.show(mode === 'navigate' && active && active.url !== 'about:blank' ? active.url : '');
  paletteInput.focus();
  paletteInput.select();
  selected = 0;
  historyResults = [];
  stopLookup();
  refreshMeaning();
  updatePalette();
  refreshHistory();
}

function closePalette() {
  if (palette.hidden) return;
  palette.hidden = true;
  clearTimeout(meaningTimer);
  stopLookup();
  api.closePalette();
}

type PaletteGroup = '' | 'Tailscale' | 'Developer' | 'Actions' | 'Tabs' | 'History' | 'Archive' | 'By Meaning' | 'Can’t Find It?';

/** Commands the bar can run, found by typing any word of their label or keywords. */
const ACTIONS: Array<{ label: string; keywords: string; icon: IconName; shortcut?: string; when?: () => boolean; run: () => void }> = [
  { label: 'New Space', keywords: 'space create add', icon: 'space', shortcut: 'newSpace', run: () => api.newSpace() },
  { label: 'Edit Space', keywords: 'space rename emoji colour color icon', icon: 'space', run: () => state && openSpaceEditor(state.activeSpaceId) },
  { label: 'New Flechinha Window', keywords: 'flechinha little mini small window quick lookup', icon: 'miniWindow', shortcut: 'newFlechinha', run: () => api.newFlechinha() },
  { label: 'Settings', keywords: 'preferences settings config options', icon: 'settings', shortcut: 'settings', run: () => api.openSettings() },
  { label: 'Responsive View', keywords: 'mobile phone responsive device split', icon: 'phone', shortcut: 'responsive', run: () => api.toggleResponsive() },
  { label: 'Stay On Top', keywords: 'stay on top float always above window pin', icon: 'miniWindow', run: () => api.toggleStayOnTop() },
  { label: 'Swap Split Sides', keywords: 'split swap sides flip switch left right', icon: 'columns', run: () => api.swapSplit() },
  { label: 'Toggle Sidebar', keywords: 'sidebar hide show', icon: 'sidebar', shortcut: 'toggleSidebar', run: () => api.toggleSidebar() },
  { label: 'Clear Today Tabs', keywords: 'clear archive today close', icon: 'archive', shortcut: 'clearToday', run: () => api.clearToday() },
  { label: 'Show Downloads', keywords: 'downloads files', icon: 'download', run: () => (downloadsPanel.hidden = false) },
  // An incognito window keeps no Spaces, so no notes.
  ...(document.documentElement.dataset.incognito !== undefined
    ? []
    : [
        { label: 'Space Notes', keywords: 'space notes notepad note checklist todo scratchpad', icon: 'note' as const, run: () => toggleNotes(true) },
        { label: 'Add Page to Notes', keywords: 'add page notes note save link selection clip space', icon: 'note' as const, run: () => api.addPageToNotes() },
      ]),
  {
    label: 'Import from another browser',
    keywords: 'import migrate bookmarks history arc dia chrome safari firefox brave edge vivaldi opera',
    icon: 'import',
    run: () => api.openSettings('import'),
  },
  {
    label: 'Import from Flecha (Electron)',
    keywords: 'import migrate electron flecha spaces tabs',
    icon: 'import',
    run: () => api.importMenu(),
  },
  { label: 'Summarize Page', keywords: 'ai local model ollama summary résumer résumé tldr page selection', icon: 'sparkle', shortcut: 'summarizePage', run: () => api.openAi('summarize') },
  { label: 'Ask About Page', keywords: 'ai local model ollama question chat demander poser page selection', icon: 'sparkle', run: () => api.openAi('ask') },
  { label: 'Translate Page Text', keywords: 'ai local model ollama translation traduire traduction language selection', icon: 'sparkle', run: () => api.openAi('translate') },
  { label: 'Explain Page', keywords: 'ai local model ollama explain simple expliquer selection', icon: 'sparkle', run: () => api.openAi('explain') },
  { label: 'Find To-Dos on Page', keywords: 'ai local model ollama todos tasks dates deadlines tâches échéances', icon: 'sparkle', run: () => api.openAi('todos') },
  { label: 'Compare Tabs', keywords: 'ai local model ollama compare selected split comparer comparaison onglets table', icon: 'sparkle', run: () => api.compareTabs() },
  { label: 'Tidy Tabs with AI', keywords: 'ai local model ollama tidy group organize sort folders today ranger trier grouper onglets dossiers', icon: 'sparkle', run: () => api.tidyTabs() },
  { label: 'Undo Tidy Tabs', keywords: 'ai tidy undo revert restore back folders today annuler défaire ranger onglets dossiers', icon: 'sparkle', when: () => !!state?.canUndoTidy, run: () => api.undoTidyTabs() },
  { label: 'Fix Spelling and Grammar', keywords: 'ai local model ollama write correct proofread corriger correction orthographe grammaire fautes text field', icon: 'pencil', run: () => api.openWriting('fix') },
  { label: 'Shorten', keywords: 'ai local model ollama write shorter raccourcir court text field', icon: 'pencil', run: () => api.openWriting('shorten') },
  { label: 'Make It Friendlier', keywords: 'ai local model ollama write tone warm friendly ton amical chaleureux text field', icon: 'pencil', run: () => api.openWriting('friendly') },
  { label: 'Make It More Formal', keywords: 'ai local model ollama write tone polite formal ton formel poli text field', icon: 'pencil', run: () => api.openWriting('formal') },
  { label: 'Translate What I Wrote', keywords: 'ai local model ollama write translation traduire traduction text field', icon: 'pencil', run: () => api.openWriting('translate') },
  { label: 'Open Boosts', keywords: 'boosts folder scripts css', icon: 'zap', run: () => api.openBoostsFolder() },
  { label: 'Reveal Tab in Sidebar', keywords: 'reveal find show tab sidebar where', icon: 'sidebar', run: () => api.revealTab() },
  {
    label: 'Reset Pinned Tabs',
    keywords: 'reset pinned tabs home space original',
    icon: 'reload',
    run: () => state && api.resetSpaceTabs(state.activeSpaceId),
  },
  { label: 'Capture Full Page', keywords: 'capture screenshot full page png image', icon: 'camera', run: () => api.captureFullPage() },
  { label: 'Reader Mode', keywords: 'reader reading mode article text read view', icon: 'reader', run: () => api.toggleReader() },
  { label: 'Dark Mode for This Site', keywords: 'dark mode night invert black site page', icon: 'moon', run: () => api.toggleDarkSite() },
  { label: 'Save This Page', keywords: 'save page copy offline download archive html', icon: 'download', run: () => api.savePage() },
  { label: 'Save This Site…', keywords: 'save site website copy clone offline download mirror', icon: 'download', run: () => api.saveSite() },
  { label: 'Copy Selection as Quote', keywords: 'copy quote selection markdown cite', icon: 'copy', run: () => api.copyQuote() },
  { label: 'Live Subtitles', keywords: 'live subtitles captions transcribe speech video audio translate whisper', icon: 'subtitles', run: () => api.liveSubtitles() },
  { label: 'Make Subtitles for This Video', keywords: 'make generate subtitles captions transcribe whole video audio file srt vtt whisper', icon: 'subtitles', run: () => api.makeSubtitles() },
  { label: 'Save Subtitles', keywords: 'save export subtitles captions srt vtt', icon: 'subtitles', run: () => api.subtitlesMenu() },
  { label: 'View Archive', keywords: 'archive archived closed tabs history restore', icon: 'archive', run: () => api.openSettings('archive') },
  { label: 'View Snoozed Tabs', keywords: 'snooze snoozed later tabs list', icon: 'clock', run: () => api.openSettings('archive') },
  { label: 'Air Traffic Control', keywords: 'air traffic control links rules route space other apps', icon: 'link', run: () => api.openSettings('tabs') },
  { label: 'Fill Password', keywords: 'fill password sign in log in login autofill account key', icon: 'key', run: () => api.fillPassword() },
  { label: 'Suggest a Strong Password', keywords: 'suggest strong password generate new random sign up key', icon: 'key', run: () => api.suggestPassword() },
  { label: 'Paste One-Time Code', keywords: 'paste one-time code otp sms verification two-factor 2fa copied key', icon: 'key', run: () => api.pasteCode() },
  ...(IS_MAC
    ? ([
        { label: 'Fill from Apple Passwords', keywords: 'fill apple passwords icloud keychain autofill sign in touch id key', icon: 'key', run: () => api.applePasswords() },
        { label: 'Open Apple Passwords', keywords: 'open apple passwords app icloud keychain codes', icon: 'key', run: () => api.openApplePasswords() },
      ] as const)
    : []),
  { label: 'Passwords for This Site', keywords: 'passwords site saved accounts logins manage show edit key', icon: 'key', run: () => api.sitePasswords() },
  { label: 'Clear Browsing Data', keywords: 'clear browsing data history cookies cache privacy', icon: 'trash', run: () => api.openSettings('privacy') },
  { label: 'New Tor Window', keywords: 'tor onion private incognito anonymous window', icon: 'shield', run: () => api.newTorWindow() },
  { label: 'New Private Window Through This Connection', keywords: 'private incognito proxy vpn window connection', icon: 'shield', run: () => api.newPrivateWindow() },
  { label: 'New Tor Identity', keywords: 'tor identity circuit anonymous fresh', icon: 'reload', run: () => api.newIdentity() },
  { label: 'New Tor Circuit for This Site', keywords: 'tor circuit site relay', icon: 'reload', run: () => api.newCircuit() },
  { label: 'Check My Connection', keywords: 'check connection address ip leak dns webrtc tor vpn', icon: 'shield', run: () => api.checkConnection() },
  { label: 'Connection', keywords: 'connection proxy vpn tor socks wireguard onion tailscale address', icon: 'shield', run: () => api.openSettings('connection') },
  { label: 'Export Spaces', keywords: 'export spaces backup save file json', icon: 'download', run: () => api.exportSpaces() },
  // The sidebar can't open a file picker, so this lands on Settings' Import… button.
  { label: 'Import Spaces from File', keywords: 'import spaces restore backup file json', icon: 'import', run: () => api.openSettings('tabs-spaces') },
];

function matchingActions<T extends { label: string; keywords: string; when?: () => boolean }>(q: string, actions: T[]) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length || q.length < 2) return [];
  return actions.filter((a) => {
    if (a.when && !a.when()) return false;
    const haystack = fold(`${a.label} ${a.keywords}`).split(/\s+/);
    return words.every((w) => haystack.some((h) => h.startsWith(w)));
  });
}

for (const action of ACTIONS) Object.assign(action, translateCommand(action));

function itemIcon(source: IconName | TabInfo | string) {
  if (typeof source === 'object') return favicon(source);
  if (source in ICONS) return icon(source as IconName);
  // A URL: show its site's icon, as if it were a tab.
  return favicon({ id: '', url: source, title: '', lastActive: 0 });
}

function updatePalette() {
  if (!state) return;
  const q = paletteAddress.value();
  const matches = finder(q);
  const items: PaletteItem[] = [];
  const open = { navigate: api.navigate, 'new-tab': api.newTab, split: api.splitNew }[paletteMode];
  const activeId = state.spaces.find((s) => s.id === state!.activeSpaceId)?.activeTabId;
  const activeUrl = activeId ? state.tabs[activeId]?.url : undefined;

  $('palette-mode').textContent = t({ navigate: 'Current Tab', split: 'Split View', 'new-tab': '' }[paletteMode]);

  if (lookup) {
    for (const entry of lookup.pages) items.push({ group: '', icon: entry.url, label: entry.title, sub: host(entry.url), run: () => open(entry.url) });
    return showItems(items, lookup.note);
  }

  // The network's devices, where they may open: only in this tab if it is the one that is allowed.
  const network = state.tailscale;
  const openDevice = (url: string) => (network?.space ? open(url) : api.navigate(url));
  const typed = network && deviceTyped(q, network.devices);
  const device = ({ name, online }: { name: string; online: boolean }, url: string): PaletteItem => ({ group: 'Tailscale', icon: 'network', label: name, sub: online ? host(url) : 'Offline', run: () => openDevice(url) });

  if (q) {
    const isUrl = webAddress(q) !== undefined;
    const searchItem: PaletteItem = {
      group: '',
      icon: isUrl ? 'globe' : 'search',
      label: readableUrl(q),
      sub: isUrl ? t('Open') : t('Search {engine}', { engine: state.searchEngineName }),
      run: () => open(q),
    };

    // `env` lists the current page on the project's other environments.
    if (/^env\b/i.test(q) && state.environment) {
      for (const target of state.environment.switches) {
        items.push({ group: 'Developer', icon: 'code', label: t('Switch to {name}', { name: target.label }), sub: host(target.url), run: () => api.navigate(target.url) });
      }
    }
    // `boost` edits this site's boost files.
    if (/^boost/i.test(q) && activeUrl) {
      const site = host(activeUrl);
      items.push({ group: 'Developer', icon: 'zap', label: t('Edit boost script for {site}', { site }), sub: 'TypeScript', run: () => api.editBoost('script') });
      items.push({ group: 'Developer', icon: 'zap', label: t('Edit boost styles for {site}', { site }), sub: t('CSS, live'), run: () => api.editBoost('styles') });
    }
    for (const dev of devSuggestions(q, activeUrl)) {
      items.push({
        group: 'Developer',
        icon: dev.url ? dev.url : 'code',
        label: dev.label,
        sub: dev.sub,
        detail: dev.copy,
        run: () => (dev.url ? open(dev.url) : api.copyText(dev.copy ?? '', 'Copied')),
      });
    }
    // `snooze` puts the tab you're on away, until any time its menu offers. Only by that word:
    // "tomorrow" or "next week" is a search, and Enter would send the tab off instead.
    if (/^snoo/i.test(q) && activeId && activeUrl !== 'about:blank' && !('incognito' in document.documentElement.dataset)) {
      const until: Array<{ label: string; at?: number }> = [...snoozeChoices(), { label: 'a Date and Time…' }];
      for (const { label, at } of matchingActions(q, until.map((c) => ({ ...c, label: `Snooze Until ${c.label}`, keywords: '' })))) {
        items.push({ group: 'Actions', icon: 'clock', label, sub: at === undefined ? '' : momentLabel(at), run: () => api.snoozeTab(activeId, at) });
      }
    }
    for (const action of matchingActions(q, ACTIONS).slice(0, 4)) {
      items.push({ group: 'Actions', icon: action.icon, label: action.label, sub: '', hint: action.shortcut && state.shortcuts[action.shortcut], run: action.run });
    }
    // A matching shortcut or action is what was meant (`gh 12`, `settings`); otherwise searching is.
    if (items.length && !isUrl) items.push(searchItem);
    else items.unshift(searchItem);
    // A device by its name: that, rather than a search, which would tell the search engine of it.
    if (typed) items.unshift({ ...device(typed.device, typed.url), group: '', label: q, sub: 'Open' });
    // A pasted magnet link is for the torrent app, not for the search engine.
    items.unshift(...torrents.suggestions(q));
  }
  for (const one of (network?.devices ?? []).filter((d) => d !== typed?.device && d.name.includes(q.toLowerCase())).slice(0, 6)) items.push(device(one, one.url));

  const openTabs = Object.values(state.tabs)
    .filter((t) => matches(t.title, t.url) && !(paletteMode === 'split' && t.id === activeId))
    .sort((a, b) => b.lastActive - a.lastActive)
    .slice(0, q ? 6 : 8);
  for (const tab of openTabs) {
    items.push({
      group: 'Tabs',
      icon: tab,
      label: tabTitle(tab),
      sub: host(tab.url),
      run: paletteMode === 'split' ? () => api.splitWith(tab.id) : () => api.activate(tab.id),
    });
  }

  if (q) {
    const seen = new Set(openTabs.map((t) => t.url));
    for (const entry of historyResults.filter((e) => !seen.has(e.url)).slice(0, 6)) {
      seen.add(entry.url);
      items.push({ group: 'History', icon: entry.url, label: entry.title || entry.url, sub: host(entry.url), run: () => open(entry.url) });
    }
    const reopen = paletteMode === 'split' ? api.splitNew : api.newTab;
    for (const item of state.archive.filter((a) => !seen.has(a.url) && matches(a.title, a.url)).slice(0, 5)) {
      seen.add(item.url);
      items.push({ group: 'Archive', icon: item.url, label: item.title || item.url, sub: host(item.url), run: () => reopen(item.url) });
    }
    for (const entry of meaningResults.filter((e) => !seen.has(e.url))) {
      items.push({ group: 'By Meaning', icon: entry.url, label: entry.title, sub: host(entry.url), run: () => open(entry.url) });
    }
    if (canDescribe(q)) {
      items.push({ group: 'Can’t Find It?', icon: 'sparkle', label: `Search my history for “${q}”`, sub: 'Only this text goes to your AI model', lookup: true, run: () => void lookUp(q) });
    }
  }
  showItems(items);
}

function showItems(items: PaletteItem[], note?: string) {
  // Results that come in above the last item don't take the selection from it.
  if (paletteItems[selected]?.lookup && items.at(-1)?.lookup) selected = items.length - 1;
  paletteItems = items;
  selected = Math.min(selected, Math.max(items.length - 1, 0));
  const rows: HTMLElement[] = note ? [h('li', { class: 'note' }, note)] : [];
  let group: PaletteGroup | undefined;
  items.forEach((item, i) => {
    if (item.group !== group) {
      group = item.group;
      if (group) rows.push(h('li', { class: 'group-label' }, t(group)));
    }
    rows.push(
      h(
        'li',
        {
          class: `item${i === selected ? ' selected' : ''}`,
          dataset: { index: String(i) },
          onmousemove: () => {
            if (selected !== i) (selected = i), updatePalette();
          },
          onmousedown: (e: Event) => {
            e.preventDefault();
            runItem(i);
          },
        },
        h('span', { class: 'item-icon' }, itemIcon(item.icon)),
        h('span', { class: 'label' }, item.label),
        item.sub ? h('span', { class: 'sub' }, item.sub) : null,
        item.hint ? h('kbd', {}, item.hint) : null,
        h('kbd', { class: 'enter' }, '↵'),
      ),
    );
  });
  paletteList.replaceChildren(...rows);
  paletteList.querySelector('.item.selected')?.scrollIntoView({ block: 'nearest' });
  const detail = $('palette-detail');
  detail.hidden = !items[selected]?.detail;
  detail.textContent = items[selected]?.detail ?? '';
}

function runItem(i: number) {
  const item = paletteItems[i];
  if (!item) return;
  item.run();
  if (!item.lookup) closePalette();
}

// History lives in the main process; results arrive asynchronously and are dropped if stale.
let historyResults: HistoryEntry[] = [];
function refreshHistory() {
  const q = paletteAddress.value();
  if (!q) {
    historyResults = [];
    return;
  }
  api.searchHistory(q).then((results) => {
    if (paletteAddress.value() !== q || palette.hidden) return;
    historyResults = results;
    updatePalette();
  });
}

// Seen pages that are about what's typed, in other words. A model looks for them, so only once typing
// has paused, and they come last: nothing above them moves.
let meaningResults: HistoryEntry[] = [];
let meaningTimer = 0;
function refreshMeaning() {
  clearTimeout(meaningTimer);
  meaningResults = [];
  const q = paletteInput.value.trim();
  if (q.length < 4 || webAddress(q) !== undefined) return;
  meaningTimer = window.setTimeout(async () => {
    const results = await api.searchPages(q).catch(() => []);
    if (!results.length || paletteInput.value.trim() !== q || palette.hidden) return;
    meaningResults = results;
    updatePalette();
  }, 400);
}

// A page described in words its title doesn't have, looked for only when asked: a model gives words
// for it (findPages.ts). What it finds takes the place of the other results until something is typed.
let lookup: { note: string; pages: HistoryEntry[]; abort: AbortController } | undefined;
/** Not an address, nor in an incognito window, which leaves the history and the model alone. */
const canDescribe = (q: string) => q.length >= 4 && webAddress(q) === undefined && !('incognito' in document.documentElement.dataset);

function stopLookup() {
  lookup?.abort.abort();
  lookup = undefined;
}

async function lookUp(q: string) {
  stopLookup();
  const mine = (lookup = { note: 'Asking your AI model for words to look for…', pages: [] as HistoryEntry[], abort: new AbortController() });
  selected = 0;
  updatePalette();
  try {
    const { pages, terms, model } = await api.findInHistory(q, mine.abort.signal);
    mine.pages = pages;
    if (pages.length) mine.note = `In your history, with words from ${model}`;
    else mine.note = terms.length ? `Nothing in your history fits. Looked for ${terms.slice(0, 6).join(', ')}${terms.length > 6 ? '…' : '.'}` : `${model} gave no words to look for. Try describing the page differently.`;
  } catch (err) {
    mine.note = err instanceof Error ? err.message : String(err);
  }
  if (lookup === mine) updatePalette();
}

paletteInput.addEventListener('input', () => {
  selected = 0;
  stopLookup();
  refreshMeaning();
  updatePalette();
  refreshHistory();
});
paletteInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePalette();
  else if (e.key === 'Enter') runItem(selected);
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = paletteItems.length;
    if (n) selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    updatePalette();
  } else return;
});
palette.addEventListener('mousedown', (e) => {
  if (e.target === palette) closePalette();
});
paletteInput.addEventListener('blur', () => setTimeout(() => document.activeElement !== paletteInput && closePalette(), 0));

// ---- peek -------------------------------------------------------------------------

const peek = $('peek');
const peekBar = peek.querySelector<HTMLElement>('.peek-bar')!;

/** The page last seen with a sign-in or sign-up form in this window's Peek. */
let peekForm: { url: string; kind?: SignInKind } | undefined;
let shownPeek: PeekState | null = null;

function renderPeek(p: PeekState | null) {
  shownPeek = p;
  peek.hidden = !p;
  if (!p) return;
  const barHeight = 36;
  Object.assign(peekBar.style, {
    left: `${p.bounds.x}px`,
    top: `${p.bounds.y - barHeight - 6}px`,
    width: `${p.bounds.width}px`,
  });
  peekBar.querySelector('.peek-title')!.textContent = p.title || host(p.url);
  // Chromium fills and saves passwords in tabs only: say so before you type one here.
  const kind = peekForm?.url === p.url ? peekForm.kind : undefined;
  $('peek-open').classList.toggle('sign-in', !!kind);
  $('peek-open').dataset.tip = kind ? 'Passwords fill and save in tabs only' : 'Open as a tab';
  $('peek-open').replaceChildren(icon(kind ? 'key' : 'external'), kind === 'new' ? 'Open as Tab to Sign Up' : kind ? 'Open as Tab to Sign In' : 'Open as Tab');
}

peek.addEventListener('mousedown', (e) => {
  if (e.target === peek) api.closePeek();
});
$('peek-open').onclick = () => api.promotePeek();
$('peek-close').onclick = () => api.closePeek();

// ---- downloads --------------------------------------------------------------------

const downloadsPanel = $('downloads-panel');

function formatBytes(n: number) {
  if (n < 1024) return `${n} ${t('B')}`;
  const units = ['KB', 'MB', 'GB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) (value /= 1024), unit++;
  const digits = value < 10 ? 1 : 0;
  return `${value.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false })} ${t(units[unit])}`;
}

/** What a download in progress is waiting for, and the reason in full for the tooltip. */
const WAITING = {
  place: ['Choose where to save it', 'The window asks where to save each file, one after the other.'],
  insecure: ['Not secure (http)', "This file didn't come over a secure connection all the way, so someone on the network could have changed it. Keep it only if you trust it."],
  dangerous: ['Could harm your computer', 'Files of this kind can harm your computer. Keep it only if you trust where it comes from.'],
  held: ['Held back by Chromium', 'Chromium is waiting for your answer before it keeps this file.'],
} as const;

function downloadStatus(d: DownloadInfo) {
  if (d.waiting) return t(WAITING[d.waiting][0]);
  if (d.copy) return copyStatus(d.copy, d.state === 'progressing', formatBytes);
  if (d.state === 'completed') return formatBytes(d.received);
  if (d.state === 'cancelled') return t('Cancelled');
  if (d.state === 'interrupted') return t('Failed');
  return d.total ? t('{done} of {total}', { done: formatBytes(d.received), total: formatBytes(d.total) }) : formatBytes(d.received);
}

function renderDownloads(items: DownloadInfo[], started?: DownloadInfo) {
  const active = items.filter((d) => d.state === 'progressing').length;
  const badge = $('downloads-badge');
  badge.hidden = !active;
  badge.textContent = String(active);
  if (started) downloadsPanel.hidden = false;

  $('downloads-list').replaceChildren(
    ...items.map((d) => {
      // A file held back needs a yes or a no; one that waits for its Save dialog has it there.
      const held = !!d.waiting && d.waiting !== 'place';
      const progress = d.state === 'progressing' && d.total ? d.received / d.total : d.state === 'completed' ? 1 : 0;
      return h(
        'li',
        {
          class: `download ${d.state}${held ? ' held' : ''}`,
          title: d.waiting ? `${t(WAITING[d.waiting][1])}\n${d.url}` : d.state === 'completed' ? t('Open') : d.url,
          onclick: () => api.openDownload(d.id),
        },
        h('span', { class: 'name' }, d.filename),
        h('span', { class: 'status' }, downloadStatus(d)),
        d.state === 'progressing' && !d.waiting
          ? h('span', { class: 'bar' }, h('span', { class: 'fill', style: `width: ${Math.round(progress * 100)}%` }))
          : null,
        held
          ? h(
              'span',
              { class: 'choice' },
              h('button', { class: 'text-button', onclick: () => api.keepDownload(d.id) }, 'Keep…'),
              h('button', { class: 'text-button', onclick: () => api.deleteDownload(d.id) }, 'Delete'),
            )
          : null,
        h(
          'button',
          {
            class: 'icon-button',
            title: t(d.state === 'progressing' ? (d.copy ? 'Stop, and keep what is saved' : 'Cancel') : 'Show in Finder'),
            onclick: (e: Event) => {
              e.stopPropagation();
              if (d.state === 'progressing') api.cancelDownload(d.id);
              else api.revealDownload(d.id);
            },
          },
          d.state === 'progressing' ? icon('close') : icon('folder'),
        ),
      );
    }),
  );
  if (!items.length) $('downloads-list').append(h('li', { class: 'empty' }, t('No downloads yet')));
}

$('btn-downloads').onclick = () => (downloadsPanel.hidden = !downloadsPanel.hidden);
$('btn-clear-downloads').onclick = () => api.clearDownloads();
document.addEventListener('mousedown', (e) => {
  const target = e.target as Node;
  if (!downloadsPanel.hidden && !downloadsPanel.contains(target) && !$('btn-downloads').contains(target)) {
    downloadsPanel.hidden = true;
  }
});

// ---- Space notes ------------------------------------------------------------------

const notePanel = $('note-panel');
const noteInput = $<HTMLTextAreaElement>('note-input');
const noteView = $('note-view');

/** Each Space's note is the text of its own editor; the pad sends what is typed to the Space it was typed in (lib/notes.ts). */
const notePad: NotePad = new NotePad(
  { get: (id) => api.getSpaceNote(id), edit: (id, base, text, from) => api.editSpaceNote(id, base, text, from) },
  { changed: (id) => id === notePad.shown && drawNote() },
);
api.onSpaceNote((id, text, from) => notePad.receive(id, text, from));

/** Puts text in the field. When another window changed it, the caret and scroll stay with the words around them. */
function setNoteText(next: string) {
  const before = noteInput.value;
  if (before === next) return;
  const { selectionStart, selectionEnd, selectionDirection, scrollTop } = noteInput;
  noteInput.value = next;
  noteInput.setSelectionRange(mapCaret(before, next, selectionStart), mapCaret(before, next, selectionEnd), selectionDirection);
  noteInput.scrollTop = scrollTop;
}

/** The note as read: its checkboxes can be ticked and its links opened. Text goes in as text, never as markup. */
function renderNoteView(text: string) {
  const { scrollTop } = noteView;
  noteView.replaceChildren(
    ...parseNote(text).map((line) => {
      const from = line.box ? line.box.body : line.start;
      const body = text.slice(from, line.end);
      const parts: Node[] = [];
      let at = 0;
      const plain = (to: number) => to > at && parts.push(h('span', { dataset: { off: String(from + at) } }, body.slice(at, to)));
      for (const link of findLinks(body)) {
        plain(link.start);
        parts.push(
          h(
            'a',
            {
              href: link.url,
              dataset: { off: String(from + link.start) },
              title: link.url,
              onclick: (e: Event) => {
                e.preventDefault();
                api.newTab(link.url);
              },
            },
            body.slice(link.start, link.end),
          ),
        );
        at = link.end;
      }
      plain(body.length);
      const classes = ['note-line', ...(line.box ? ['has-box', ...(line.box.checked ? ['done'] : [])] : [])];
      const row = h('div', { class: classes.join(' '), dataset: { end: String(line.end) } });
      if (line.box) {
        const { mark } = line.box;
        row.append(
          h('input', { type: 'checkbox', class: 'note-box', checked: line.box.checked, 'aria-label': 'Done', onchange: () => tickNoteBox(mark) }),
          h('span', { class: 'note-text' }, ...parts),
        );
      } else row.append(...parts);
      return row;
    }),
  );
  noteView.scrollTop = scrollTop;
}

function tickNoteBox(mark: number) {
  const sync = notePad.current;
  if (!sync || !notePad.shown) return;
  const next = toggleBox(sync.value, mark);
  if (next === sync.value) return;
  setNoteText(next);
  notePad.type(next);
  renderNoteView(next);
  // Ticking is one click: it shows in the other windows at once, not after the typing pause.
  void notePad.flush(notePad.shown);
}

/** Shows the Space's note: the field while it is being written (or empty), the readable view otherwise. */
function drawNote() {
  const sync = notePad.current;
  noteInput.disabled = !sync;
  if (!sync) {
    noteInput.value = '';
    noteInput.hidden = false;
    noteView.hidden = true;
    return;
  }
  setNoteText(sync.value);
  const writing = document.activeElement === noteInput || !sync.value;
  if (!writing) renderNoteView(sync.value);
  noteInput.hidden = !writing;
  noteView.hidden = writing;
}

function writeNote(offset?: number) {
  const { scrollTop } = noteView;
  noteView.hidden = true;
  noteInput.hidden = false;
  noteInput.focus();
  const at = offset ?? noteInput.value.length;
  noteInput.setSelectionRange(at, at);
  if (offset !== undefined) noteInput.scrollTop = scrollTop;
}

function readNote() {
  const sync = notePad.current;
  if (!sync?.value) return;
  const { scrollTop } = noteInput;
  renderNoteView(sync.value);
  noteInput.hidden = true;
  noteView.hidden = false;
  noteView.scrollTop = scrollTop;
}

/** Where in the note a click on its readable view lands. */
function noteOffsetAt(e: MouseEvent, text: string) {
  const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
  const node = caret?.startContainer;
  const word = (node instanceof Text ? node.parentElement : (node as Element | null | undefined))?.closest<HTMLElement>('[data-off]');
  if (caret && node instanceof Text && word) return Number(word.dataset.off) + caret.startOffset;
  const line = (e.target as Element).closest<HTMLElement>('.note-line');
  return line ? Number(line.dataset.end) : text.length;
}

function renderNotePanel(s: UiState) {
  const space = s.spaces.find((sp) => sp.id === s.activeSpaceId) ?? s.spaces[0];
  $('btn-note').classList.toggle('has-note', s.notedSpaces.includes(space.id));
  $('note-dot').hidden = !s.notedSpaces.includes(space.id);
  $('note-title').textContent = `${space.name} notes`;
  // The Space changed (a shortcut, another click): its note takes the place of the one before.
  if (!notePanel.hidden && notePad.shown !== space.id) void showNote(space.id);
}

async function showNote(spaceId: string) {
  const loading = notePad.show(spaceId);
  drawNote();
  const loaded = await loading;
  if (notePad.shown !== spaceId) return;
  drawNote();
  if (loaded && !notePanel.hidden && !noteInput.hidden && noteView.hidden && !noteInput.disabled && !noteInput.value) noteInput.focus();
}

function toggleNotes(open = notePanel.hidden) {
  if (open === !notePanel.hidden) return;
  notePanel.hidden = !open;
  if (!open) {
    if (notePad.shown) void notePad.flush(notePad.shown);
    return;
  }
  downloadsPanel.hidden = true;
  const spaceId = state?.activeSpaceId;
  if (spaceId) void showNote(spaceId);
}

$('btn-note').onclick = () => toggleNotes();
$('btn-note-add').onclick = () => api.addPageToNotes();
noteInput.addEventListener('input', () => {
  notePad.type(noteInput.value);
  // A page that isn't on screen has its timers slowed down: what is typed there goes now.
  if (document.hidden && notePad.shown) void notePad.flush(notePad.shown);
});
noteInput.addEventListener('blur', () => {
  if (notePad.shown) void notePad.flush(notePad.shown);
  // Another window or app taking the focus is not the end of writing.
  if (document.hasFocus()) readNote();
});
noteView.addEventListener('click', (e) => {
  // A click on a box or a link is theirs, and so is the end of selecting words to copy.
  if ((e.target as Element).closest('a, input') || getSelection()?.toString()) return;
  writeNote(noteOffsetAt(e, notePad.current?.value ?? ''));
});
noteInput.addEventListener('keydown', (e) => {
  // Return carries a checklist on to the next box. Everything else, shortcuts included, is left to the browser.
  if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  const edit = continueList(noteInput.value, noteInput.selectionStart, noteInput.selectionEnd);
  if (!edit) return;
  e.preventDefault();
  noteInput.setSelectionRange(edit.from, edit.to);
  // As typing, so ⌘Z takes it back.
  if (edit.insert ? document.execCommand('insertText', false, edit.insert) : document.execCommand('delete')) return;
  noteInput.setRangeText(edit.insert, edit.from, edit.to, 'end');
  noteInput.dispatchEvent(new Event('input'));
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || notePanel.hidden) return;
  if (document.activeElement === noteInput && noteInput.value) noteInput.blur();
  else toggleNotes(false);
});
document.addEventListener('mousedown', (e) => {
  const target = e.target as Node;
  if (!notePanel.hidden && !notePanel.contains(target) && !$('btn-note').contains(target)) toggleNotes(false);
});
// What is typed reaches the other windows when this one is left, not only after the pause.
window.addEventListener('blur', () => notePad.flushAll());
document.addEventListener('visibilitychange', () => document.hidden && notePad.flushAll());
window.addEventListener('pagehide', () => notePad.flushAll());
if (document.documentElement.dataset.incognito !== undefined) $('btn-note').hidden = true;
api.onState(renderNotePanel);

const torrents = setupTorrents({ panel: downloadsPanel, h, icon, formatBytes });

// ---- drop a tab on the page to split ---------------------------------------------------

const splitDrop = $('split-drop');

/**
 * Drop zones over the page while a tab is dragged, unless it's the tab already on screen. A half
 * of the split on screen gets them too: dropped on the other side, the halves trade places.
 */
function showSplitDrop(tabId: string) {
  const space = state?.spaces.find((s) => s.id === state!.activeSpaceId);
  if (!space?.activeTabId) return;
  const splitOnScreen = !!space.split?.includes(space.activeTabId);
  const half = splitOnScreen && space.split!.includes(tabId);
  if (half ? space.splitMode === 'responsive' : space.activeTabId === tabId) return;
  // Where the page is: right of the docked sidebar, else the whole window inside the gap.
  const left = document.body.dataset.sidebar === 'docked' ? $('sidebar').offsetWidth : 8;
  Object.assign(splitDrop.style, { left: `${left}px`, top: '8px', right: '8px', bottom: '8px' });
  splitDrop.hidden = false;
  api.setTabDragging(true);
}

function hideSplitDrop() {
  if (splitDrop.hidden) return;
  splitDrop.hidden = true;
  for (const half of splitDrop.children) half.classList.remove('over');
  api.setTabDragging(false);
}

for (const half of splitDrop.querySelectorAll<HTMLElement>('.drop-half')) {
  half.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    half.classList.add('over');
  });
  half.addEventListener('dragleave', () => half.classList.remove('over'));
  half.addEventListener('drop', (e) => {
    const id = e.dataTransfer?.getData(DRAG_TYPE);
    e.preventDefault();
    splitDrop.hidden = true;
    for (const h of splitDrop.children) h.classList.remove('over');
    if (id) api.dropToSplit(id, half.dataset.side as 'left' | 'right');
    else api.setTabDragging(false);
  });
}

// ---- hidden sidebar: reveal at the edge, hide again when the mouse leaves -------------

// The edge strip stays under the pointer while the floating sidebar is out (it covers the gap
// between the window's edge and the card, styles.css), so the card sliding in under a pointer
// resting at the edge never reads as leaving it. We also track the last pointer position so
// moving onto the sidebar during its slide-in animation (before mouseenter fires) or brushing
// 1mm onto an adjacent monitor on the left doesn't prematurely close it.
let peekCloseTimer: number | undefined;
let lastPointer: { x: number; y: number } | undefined;
const peekSidebar = $('sidebar');
const peekEdge = $('edge');
const inPeek = (el: EventTarget | null) =>
  el instanceof Node &&
  (peekSidebar.contains(el) ||
   peekEdge.contains(el) ||
   Boolean((el as Element).closest?.('.shell-menu-layer, .shell-menu, .shell-dialog')));

function isOverlayActive() {
  return (
    !palette.hidden ||
    !spaceEditor.hidden ||
    !downloadsPanel.hidden ||
    !notePanel.hidden ||
    !sitePanel.hidden ||
    !splitDrop.hidden ||
    Boolean(activeDraggedTabId) ||
    document.querySelector('.shell-menu-layer, .shell-dialog') !== null
  );
}

function isPointerOverPeek() {
  if (peekSidebar.matches(':hover') || peekEdge.matches(':hover')) return true;
  if (!lastPointer) return false;
  // offsetLeft + offsetWidth ignores the slide-in transform, so it matches the settled card right edge.
  const right = peekSidebar.offsetLeft + peekSidebar.offsetWidth;
  return lastPointer.x >= 0 && lastPointer.x <= right && lastPointer.y >= 0 && lastPointer.y <= window.innerHeight;
}

function keepPeek() {
  clearTimeout(peekCloseTimer);
  peekCloseTimer = undefined;
  peekSidebar.classList.remove('peek-leaving');
}

function leavePeek(e?: MouseEvent) {
  if (document.body.dataset.sidebar !== 'floating') return;
  if (e && inPeek(e.relatedTarget)) return;
  // On dual-monitor setups with a display to the left, overshooting the left edge by 1mm
  // moves the pointer onto the other monitor (relatedTarget === null, clientX <= 4).
  // Keep the sidebar open until the user clicks elsewhere (window blur) or moves right.
  if (e && e.relatedTarget === null && e.clientX <= 4) return;
  clearTimeout(peekCloseTimer);
  peekCloseTimer = window.setTimeout(() => {
    peekCloseTimer = undefined;
    if (document.body.dataset.sidebar !== 'floating') return;
    // Stay open while something inside it is being used or the pointer is still over it.
    if (isOverlayActive() || isPointerOverPeek()) return;
    peekSidebar.classList.add('peek-leaving');
  }, 300);
}

document.addEventListener('mousemove', (e) => {
  lastPointer = { x: e.clientX, y: e.clientY };
  if (document.body.dataset.sidebar !== 'floating') return;
  if (isPointerOverPeek()) keepPeek();
  else if (peekCloseTimer === undefined && !peekSidebar.classList.contains('peek-leaving')) leavePeek();
});

// The page is a view of its own over this one: a pointer that goes into it, or off the window,
// leaves this document, and where it last was here no longer says where it is.
document.documentElement.addEventListener('mouseleave', () => {
  lastPointer = undefined;
});

window.addEventListener('blur', () => {
  if (document.body.dataset.sidebar !== 'floating' || isOverlayActive()) return;
  lastPointer = undefined;
  clearTimeout(peekCloseTimer);
  peekCloseTimer = undefined;
  peekSidebar.classList.add('peek-leaving');
});

peekEdge.addEventListener('mouseenter', () => {
  keepPeek();
  api.setSidebarPeek(true);
});
peekSidebar.addEventListener('mouseenter', keepPeek);
peekEdge.addEventListener('mouseleave', leavePeek);
peekSidebar.addEventListener('mouseleave', leavePeek);

window.addEventListener('shell-menu-open', keepPeek);
window.addEventListener('shell-menu-close', () => {
  if (document.body.dataset.sidebar === 'floating' && !isPointerOverPeek()) leavePeek();
});

// Hidden once it has slid out, unless the pointer returned over it.
peekSidebar.addEventListener('animationend', (e) => {
  if (e.target !== peekSidebar || !peekSidebar.classList.contains('peek-leaving')) return;
  if (isPointerOverPeek()) keepPeek();
  else api.setSidebarPeek(false);
});

// ---- tooltips ---------------------------------------------------------------------

const tooltip = $('tooltip');
let tipTimer: number | undefined;
let tipTarget: HTMLElement | undefined;

function showTip(target: HTMLElement) {
  // A button that shows only on hover (a tab's close button) has no box once the pointer has
  // gone; placed by that empty box, the tooltip would sit in the window's top corner.
  const r = target.getBoundingClientRect();
  if (!target.isConnected || (!r.width && !r.height)) return hideTip();
  $('tooltip-text').textContent = target.dataset.tip ?? '';
  const kbd = $('tooltip-kbd');
  kbd.textContent = target.dataset.kbd ?? '';
  kbd.hidden = !target.dataset.kbd;
  tooltip.hidden = false;
  const t = tooltip.getBoundingClientRect();
  const below = r.bottom + 6 + t.height < window.innerHeight - 8;
  const left = Math.min(Math.max(r.left + r.width / 2 - t.width / 2, 6), window.innerWidth - t.width - 6);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${below ? r.bottom + 6 : r.top - t.height - 6}px`;
}

let tipHiddenAt = 0;

function hideTip() {
  clearTimeout(tipTimer);
  tipTarget = undefined;
  if (!tooltip.hidden) tipHiddenAt = Date.now();
  tooltip.hidden = true;
}

document.addEventListener('pointerover', (e) => {
  const target = (e.target as Element).closest<HTMLElement>('[data-tip]');
  if (target === tipTarget) return;
  hideTip();
  if (!target || !target.dataset.tip) return;
  tipTarget = target;
  // Once one tooltip is showing, moving to the next button shows its tooltip right away.
  tipTimer = window.setTimeout(() => showTip(target), Date.now() - tipHiddenAt < 400 ? 0 : 550);
});
// Leaving the page (to the traffic lights, or the web page beside the sidebar) fires no pointerover here.
document.addEventListener('pointerout', (e) => !e.relatedTarget && hideTip());
document.addEventListener('pointerdown', hideTip, true);
document.addEventListener('scroll', hideTip, true);
window.addEventListener('blur', hideTip);

// ---- wiring ---------------------------------------------------------------------

$('btn-sidebar').onclick = () => api.toggleSidebar();
$('btn-back').onclick = () => api.back();
$('btn-forward').onclick = () => api.forward();
$('btn-reload').onclick = () => api.reload();
$('urlbar').onclick = () => api.openPalette('navigate');
$('btn-newtab').onclick = () => api.openPalette('new-tab');
$('btn-clear').onclick = () => api.clearToday();
$('btn-newspace').onclick = () => api.newSpace();
// On a new tab page, what you search for opens in that blank tab rather than another one.
$('empty-new-tab').onclick = () => api.openPalette(surface === 'newtab' ? 'navigate' : 'new-tab');
$('space-header').ondblclick = () => state && openSpaceEditor(state.activeSpaceId);
$('space-header').oncontextmenu = (e) => {
  e.preventDefault();
  if (state) api.spaceMenu(state.activeSpaceId);
};
// As in Arc, right-clicking the sidebar's empty background (between and below the tabs, the
// toolbar's gaps) opens the current Space's menu. Rows, buttons, fields and popovers aren't
// background: they have their own menu, the native edit menu, or none.
$('sidebar').addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented || !state) return;
  if ((e.target as Element).closest('button, a, input, textarea, select, label, [contenteditable], .row, .popover, #extensions, #urlbar-wrap, #agent-status, #connection')) return;
  e.preventDefault();
  api.spaceMenu(state.activeSpaceId);
});

acceptDrops($('favorites'), { zone: 'favorites' });
acceptDrops($('pinned'), { zone: 'pinned' });
acceptDrops($('today'), { zone: 'today' });
acceptDrops($('btn-newtab'), { zone: 'today' });

const activeSpace = () => state?.spaces.find((s) => s.id === state!.activeSpaceId);
$('agent-status').addEventListener('click', () => api.openSettings(state?.agent?.sessionId ? `agents/${encodeURIComponent(state.agent.sessionId)}` : 'agents'));
$('local-servers-header').addEventListener('click', () => api.setLocalServersCollapsed(!state?.localServersCollapsed));
$('btn-new-folder').addEventListener('click', (e) => {
  e.stopPropagation();
  const space = activeSpace();
  if (!space) return;
  foldersBeforeNew = folderIds(space.pinned);
  if (space.pinnedCollapsed) api.setPinnedCollapsed(space.id, false);
  api.newFolder();
});
// A double click on the Space's name opens its editor, so a click there folds only once no
// second click follows; the chevron folds at once.
const SPACE_NAME_FOLD_DELAY_MS = 300;
let spaceNameFold: number | undefined;
for (const header of [$('pinned-header'), $('space-header')]) {
  header.addEventListener('click', (e) => {
    if (!header.contains($('btn-toggle-pinned'))) return;
    clearTimeout(spaceNameFold);
    const fold = () => {
      const space = activeSpace();
      if (space) api.setPinnedCollapsed(space.id, !space.pinnedCollapsed);
    };
    if (header.id !== 'space-header' || (e.target as Element).closest('#btn-toggle-pinned')) fold();
    else if (e.detail === 1) spaceNameFold = window.setTimeout(fold, SPACE_NAME_FOLD_DELAY_MS);
  });
  // A tab dropped on the header is pinned, and the section opens to show it.
  acceptDrops(header, { zone: 'pinned' });
  header.addEventListener('drop', () => {
    const space = activeSpace();
    if (space?.pinnedCollapsed) api.setPinnedCollapsed(space.id, false);
  });
}

const renderOnboarding = setupOnboarding(api, h, icon);
api.onState((s) => {
  render(s);
  renderOnboarding(s);
});
api.onPalette(openPalette);
api.onEditSpace(openSpaceEditor);
api.onRenameTab(renameTab);
api.onPeek(renderPeek);
api.onPeekSignIn((url, kind) => {
  // Every window hears of it: the address says whose Peek it is.
  const at = url ?? shownPeek?.url;
  if (at) peekForm = { url: at, kind };
  renderPeek(shownPeek);
});
api.onDownloads(renderDownloads);
api.ready();
