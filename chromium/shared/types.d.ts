import type { AgentPeer } from './agentTools';

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  /** A name the user gave the tab; page titles no longer replace it. */
  customTitle?: string;
  /** An emoji shown instead of the site's icon (pinned tabs, as in Arc). */
  emoji?: string;
  /** Playing sound right now (not persisted). */
  audible?: boolean;
  muted?: boolean;
  /** A phone-sized mirror opened by the responsive split. */
  device?: 'mobile';
  /** Pinned and favorite tabs remember where they started, like Arc. */
  homeUrl?: string;
  loading?: boolean;
  /** Where its page was scrolled when it was put to sleep, to go back there once it loads again. */
  scroll?: { url: string; x: number; y: number };
  /** Back from a snooze, and not looked at since. */
  returned?: boolean;
  lastActive: number;
  /** Back/forward entries (with scroll position) so a tab comes back as it was after a restart. */
  history?: { entries: Array<{ url: string; title: string; pageState?: string }>; index: number };
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export type PinnedNode =
  | { kind: 'tab'; tabId: string }
  /** `emoji` replaces the folder icon, as in Arc. */
  | { kind: 'folder'; id: string; name: string; open: boolean; children: PinnedNode[]; emoji?: string };

export type GlassStrength = 'subtle' | 'normal' | 'strong';

export interface Space {
  id: string;
  name: string;
  emoji?: string;
  color: string;
  pinned: PinnedNode[];
  today: string[];
  activeTabId?: string;
  /** Separate cookies, storage and logins from the other Spaces. */
  isolated?: boolean;
  /** Two tabs shown side by side (left, right) whenever either one is active. */
  split?: [string, string];
  /** `responsive`: the right side is a phone-sized mirror that follows the left side's navigation. */
  splitMode?: 'responsive';
  /** Share of the width the left pane takes, 0.2–0.8. Half and half when unset. */
  splitRatio?: number;
  /** The Pinned section is folded away in the sidebar. */
  pinnedCollapsed?: boolean;
  /** This Space's own favorites, used instead of the shared row when `favoritesPerSpace` is on. */
  favorites?: string[];
  /** The Space's notepad: plain text, up to NOTE_LIMIT characters. Not sent with the UI state (`UiState.notedSpaces`). */
  note?: string;
}

/**
 * What one window shows of the shared Spaces and tabs: its Space, the tab it has open in each
 * Space it has been in, and its own history. A tab's page is on screen in one window at most.
 */
export interface WindowView {
  activeSpaceId: string;
  /** By Space id. `null`: the window was there and shows no tab; no entry: it hasn't been there yet. */
  activeTabs: Record<string, string | null>;
  /** When this window last showed each tab, for Recent Tab. */
  recent: Record<string, number>;
  sidebarVisible: boolean;
  /** The window the session began with also knows the tabs' use before it (`TabInfo.lastActive`). */
  inheritsHistory?: boolean;
}

export interface ArchivedTab {
  url: string;
  title: string;
  closedAt: number;
}

/** A tab put away until `wakeAt`, when it comes back in its Space's Today list. */
export interface SnoozedTab extends Pick<TabInfo, 'id' | 'url' | 'title' | 'favicon' | 'customTitle' | 'muted' | 'scroll'> {
  /** Where it comes back; the active Space, if this one is gone by then. */
  spaceId: string;
  wakeAt: number;
}

/**
 * Air Traffic Control, as in Arc: links from other apps whose address matches `match` open in
 * that Space. `match` is a host (`github.com`, which covers its subdomains) optionally followed
 * by a path prefix (`github.com/anthropics`).
 */
export interface LinkRule {
  id: string;
  match: string;
  spaceId: string;
}

export interface HistoryEntry {
  url: string;
  title: string;
  visits: number;
  lastVisit: number;
}

/** Another browser on this Mac with data Flecha can bring over. */
export interface DetectedBrowser {
  id: string;
  name: string;
  profiles: number;
  hasBookmarks: boolean;
  hasHistory: boolean;
  /** Cookies to bring over, so sites stay signed in. */
  hasCookies?: boolean;
}

/** What one import brought over. Problems that didn't stop it are listed in `warnings`. */
export interface ImportResult {
  spaces: number;
  bookmarks: number;
  history: number;
  /** Cookies set, so sites stay signed in. */
  cookies: number;
  /** The keychain said no; `importBrowserCookies` asks again without repeating the rest. */
  cookiesRefused?: boolean;
  warnings: string[];
}

/**
 * What a download in progress needs from you: where to save it, or a yes, because it came over
 * http, is of a dangerous kind, or Chromium holds it back without saying why.
 */
export type DownloadWaiting = 'place' | 'insecure' | 'dangerous' | 'held';

export interface DownloadInfo {
  id: string;
  filename: string;
  path: string;
  url: string;
  received: number;
  total: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  waiting?: DownloadWaiting;
  startedAt: number;
  /** Bytes a second, while it comes. */
  speed?: number;
  /** The names of the connections it comes through, when there are several at once. */
  connections?: string[];
  /** A website being saved: `received` and `total` count pages, and this says the rest. */
  copy?: { pages: number; expected: number; bytes: number; leftOut: number; stopped?: string };
}

/** Settings › Downloads, Torrents: the app magnet links and .torrent files go to. */
export interface TorrentSettings {
  /** `system`: whatever macOS opens magnet links with, which says nothing back. */
  app: 'qbittorrent' | 'transmission' | 'system';
  /** The Web UI's address, or the RPC's; the login below goes nowhere else. */
  address: string;
  username: string;
  password: string;
  /** The app refused this login: it isn't tried again until it changes, or Test is pressed. */
  refused?: boolean;
  /** The torrents added from Flecha, newest first, by the hashes each may go by. */
  added?: Array<{ hashes: string[]; name: string; done?: boolean }>;
}

export interface EnvironmentTarget {
  label: string;
  origin: string;
}

/** One project's origins, e.g. local → staging → production. */
export interface Environment {
  id: string;
  name: string;
  targets: EnvironmentTarget[];
}

export interface ActiveEnvironment {
  name: string;
  label: string;
  tone: 'local' | 'staging' | 'production';
  /** The same page on the project's other environments. */
  switches: Array<{ label: string; tone: ActiveEnvironment['tone']; url: string }>;
}

/** A dev server found listening on this machine. */
export interface LocalServer {
  port: number;
  url: string;
  /** The project folder it runs in, or the process name. */
  name: string;
}

export type SearchEngineId = 'google' | 'duckduckgo' | 'bing' | 'brave' | 'kagi' | 'ecosia';

/**
 * The saved state. `activeSpaceId`, each Space's `activeTabId` and `sidebarVisible` are those of
 * the window last in front (store.ts, WindowView): what a window starts from, and what pages
 * that belong to no window (Settings, a Flechinha) show.
 */
export interface BrowserState {
  spaces: Space[];
  activeSpaceId: string;
  /** The favorites every Space shows; empty while `favoritesPerSpace` is on. */
  favorites: string[];
  /** Each Space has favorites of its own (Space.favorites) instead of sharing one row. Default off. */
  favoritesPerSpace?: boolean;
  tabs: Record<string, TabInfo>;
  archive: ArchivedTab[];
  snoozed?: SnoozedTab[];
  sidebarVisible: boolean;
  window?: WindowBounds;
  theme?: 'system' | 'light' | 'dark';
  /** The language of Flecha's interface; the system's when unset. */
  language?: import('./i18n').Language;
  /** Links that leave a pinned tab or favorite open in Peek. Default on. */
  peekPinnedLinks?: boolean;
  /** A Shift+clicked link opens in Peek instead of a new window. Default on. */
  peekShiftClick?: boolean;
  /** Space icons are drawn as line icons in the text colour instead of emoji. */
  monochromeIcons?: boolean;
  /** Favorites as small tiles, so the row takes less of the sidebar. */
  compactFavorites?: boolean;
  /** Frosted panes over a ground cut from the Space's colour (ui/glass.css). */
  glass?: boolean;
  /** How strong the glass is drawn. Normal when unset. */
  glassStrength?: GlassStrength;
  /** Pages that are only light are shown dark while Flecha is dark. Default off. */
  darkPages?: boolean;
  /** Sites (hosts, without `www.`) where that was chosen for the site itself, which wins. */
  darkSites?: Record<string, boolean>;
  /** The sidebar's Pinned and Today titles. Off, a line parts them and the Space's name folds the pinned tabs, as in Arc. Default on. */
  sectionTitles?: boolean;
  /** The Space's name goes above the favorites instead of below them. */
  spaceNameFirst?: boolean;
  /** A new session opens the windows the last one had, each where it was. Default on. */
  restoreWindows?: boolean;
  /** Links arriving from other apps open in a Flechinha instead of a tab. Default on. */
  openLinksInFlechinha?: boolean;
  /** The sidebar's "Running locally" section. Default on. */
  showLocalServers?: boolean;
  localServersCollapsed?: boolean;
  /** Dev server ports left out of the sidebar, the new tab page and the tour. */
  ignoredLocalPorts?: number[];
  /** Automatically enter Picture-in-Picture when switching away from a playing video or call. Default on. */
  autoPictureInPicture?: boolean;
  /** Settings › Subtitles: automatic subtitles, made on this computer. */
  subtitles?: import('./subtitles').SubtitlePrefs;
  /** Today tabs untouched this long are archived; 0 keeps them forever. Default 12. */
  archiveAfterHours?: number;
  /** Tabs not looked at for this many hours free their memory until picked; 0 never. Default 0 (lib/tabSleep.ts). */
  sleepAfterHours?: number;
  /** Sites whose tabs never sleep by themselves, by host without `www.`. */
  neverSleepSites?: string[];
  /** Remembered answers to site permission prompts, by origin then permission. */
  sitePermissions?: Record<string, Record<string, 'allow' | 'block'>>;
  searchEngine?: SearchEngineId;
  /** Where downloads go; the system Downloads folder when unset. */
  downloadsFolder?: string;
  askWhereToSave?: boolean;
  /** Big downloads come through several of the computer's connections at once: off unless turned on in Settings. */
  fastDownloads?: boolean;
  /** The connections switched on or off for it; the others are on, except mobile data. */
  downloadConnections?: import('./fastDownloads').ConnectionChoices;
  /** Off unless an app is chosen. Its password stays in the background and out of exported files. */
  torrents?: TorrentSettings;
  environments?: Environment[];
  /** Host patterns (`*.local`) whose tabs get no console error badge in the sidebar. */
  consoleBadgeHiddenHosts?: string[];
  /** Built-in ad and tracker blocking; on unless turned off. */
  adBlock?: boolean;
  /** Dangerous sites get a warning first; on unless turned off. */
  warnUnsafeSites?: boolean;
  /** Cookie banners are answered for you, with a refusal or with the necessary cookies only. Default off. */
  refuseCookieBanners?: boolean;
  /** Hosts (and their subdomains) whose cookie banners are left to you. */
  cookieBannerExceptions?: string[];
  /** The MCP bridge for coding agents: off unless turned on in Settings. */
  agent?: { enabled: boolean; token: string; search?: import('../shell/lib/agentResearch').AgentSearch };
  /** The daily backup of the Spaces: off unless turned on in Settings. It is this computer's own, so it stays out of exports. */
  spacesBackup?: {
    enabled: boolean;
    /** Absolute path. */
    folder?: string;
    /** When the last backup into `folder` was made. */
    lastAt?: number;
    /** Why the last try failed; the next hour tries again. */
    error?: BackupFailure;
  };
  /** The welcome tour has been finished (or skipped). */
  onboarded?: boolean;
  /** Your own keyboard shortcuts by command id (Electron accelerators); null removes a shortcut. */
  keybindings?: Record<string, string | null>;
  /** Air Traffic Control: where links from other apps go, first match wins. */
  linkRules?: LinkRule[];
  /** Chromium's "block third-party cookies", applied through chrome.privacy. */
  blockThirdPartyCookies?: boolean;
  privacy?: PrivacySettings;
  /** A copied link loses its tracking parameters (utm_*, fbclid…). On unless turned off. */
  cleanLinks?: boolean;
  /** Streaming sites that need Widevine open in Safari by themselves (features/drmSites.ts). */
  openDrmInSafari?: boolean;
  /** Those sites, when the list was changed in Settings; Flecha's own (lib/drm.ts) otherwise. */
  drmHosts?: string[];
  /** Keeps what the pages you see are about, on this computer, to find them by meaning. Default off. */
  pageSearch?: boolean;
}

/** Privacy for every day (features/privacy.ts); each is off unless turned on, noPings aside. */
export interface PrivacySettings {
  /** Tells sites not to sell or share your data (Global Privacy Control). */
  gpc?: boolean;
  /** Other sites aren't told which page you come from. */
  trimReferrer?: boolean;
  /** Pages open without the tracking parameters in their address. */
  cleanUrls?: boolean;
  /** No report to a site when you click a link that asks for one (<a ping>). Default on. */
  noPings?: boolean;
  /** Tor windows run no scripts. */
  torNoScripts?: boolean;
  /** Cleared when Flecha starts again. */
  clearHistory?: boolean;
  clearCookies?: boolean;
  clearCache?: boolean;
}

/** One row of Settings → Keyboard Shortcuts. */
export interface ShortcutInfo {
  id: string;
  group: string;
  label: string;
  /** For display ("⇧⌘T"); empty when the command has no shortcut. */
  keys: string;
  /** Differs from Flecha's default. */
  changed?: boolean;
  /** A family of keys like ⌘1…⌘9, shown but not recordable. */
  fixed?: boolean;
}

/** A field to fill a saved password in, only new ones (a sign-up page), or one for a one-time code. */
export type SignInKind = 'fill' | 'new' | 'code';
/** Something a coding agent did. `detail` is what lib/agentSessions.ts keeps of its arguments. */
export interface AgentStep {
  at: number;
  tool: string;
  detail?: string;
  tabId?: string;
  url?: string;
  title?: string;
  /** It didn't work, or the session was blocked. */
  failed?: 'failed' | 'blocked';
}

/** One session of a coding agent: who it is, the tabs it used and what it did. */
export interface AgentSession extends AgentPeer {
  first: number;
  last: number;
  tabs: Array<{ id: string; url: string; title: string; opened: boolean; at: number }>;
  steps: AgentStep[];
  collapsed?: boolean;
}

/** A session as Settings › Coding Agents lists it. */
export type AgentSessionView = AgentSession & { blocked: boolean; busy: boolean; openTabs: string[] };

/** A session's folder in the sidebar. */
export interface AgentFolder {
  id: string;
  title: string;
  /** Which app, folder and computer it is from. */
  place: string;
  /** Tabs it opened, which only show here. */
  own: string[];
  /** Your tabs it used, which also stay where they are. */
  used: string[];
  busy: boolean;
  blocked: boolean;
  collapsed: boolean;
}

export interface UiState extends BrowserState {
  nav: { canGoBack: boolean; canGoForward: boolean; zoom: number };
  searchEngineName: string;
  /** The active Space's colour, darkened in dark mode. */
  tint: string;
  /** docked: always there. hidden: a hover strip at the left edge. floating: shown over the page until the mouse leaves. */
  sidebarMode: 'docked' | 'hidden' | 'floating';
  /** Set when the active tab is on one of the configured environments. */
  environment?: ActiveEnvironment;
  localServers: LocalServer[];
  /** The Spaces that have a note. The notes themselves go by their own events: every keystroke would otherwise carry them to every window. */
  notedSpaces: string[];
  /** Console errors since each tab's last page load (only tabs that have some). */
  consoleErrors: Record<string, number>;
  /** Tabs put to sleep: open, but their page is out of memory until they are picked. */
  asleep: string[];
  /** Hosts that have a boost (script or styles), for the sidebar's ⚡ marker. */
  boostedHosts: string[];
  /** What the key does on each page that has a field for it, by tab id; a Flechinha's page, by Chromium's. */
  signIn: Record<string, SignInKind>;
  /** Tabs whose site forgets that its cookie banner was refused, so it isn't answered any more. */
  cookieBannersLeft: string[];
  /** Tidy Tabs made folders in the active Space this session, and can still take them back. */
  canUndoTidy: boolean;
  /** Hosts whose icon is cached and served as `favicon://<host>`. */
  faviconHosts: string[];
  /**
   * Where those icons are served instead, with `%s` for the page's URL (encoded): the Chromium
   * build's `_favicon` endpoint. Absent in Electron, which uses `favicon://`.
   */
  faviconUrl?: string;
  /** Icons by host as data URLs, for sites the browser has none of (Chromium build). */
  faviconUrls?: Record<string, string>;
  /** What a coding agent is doing, for the sidebar; `name` is its session's. */
  agent?: { connected: boolean; tabId?: string; action?: string; busy: boolean; name?: string; sessionId?: string };
  /** The tabs coding agents used in this Space, a folder for each session. */
  agentFolders?: AgentFolder[];
  /** Current shortcut per command, for display ("⌘T"); empty when removed. */
  shortcuts: Record<string, string>;
  defaultBrowser: { isDefault: boolean; canSet: boolean };
  /** The tab that last played sound, for the sidebar's media card while you're on another tab. */
  media?: { tabId: string; playing: boolean };
  /** Unset while pages go direct. */
  connection?: ConnectionView;
  /** Tailscale in some Spaces and tabs (tailscale.ts); unset while that is off. */
  tailscale?: TailscaleView;
  /** Subtitles being made for a tab, or made and still there to save. */
  subtitling?: SubtitlesView;
}

/** Where Tailscale is allowed, for the sidebar. */
export interface TailscaleView {
  /** In this window's Space. */
  space: boolean;
  /** In these tabs by themselves. */
  tabs: string[];
  /** The network's devices, where the active tab or its Space may open them. */
  devices: Array<{ name: string; url: string; online: boolean }>;
}

/** The way a window's pages go, for the sidebar (connection.ts). */
export interface ConnectionView {
  /** direct: nothing but an onion version to offer. */
  kind: 'direct' | 'tor' | 'proxy';
  /** "Tor", "Home VPN, then Tor". */
  name: string;
  state: 'ready' | 'starting' | 'down';
  /** 0–100 while Tor starts. */
  progress?: number;
  message?: string;
  /** A window of its own that keeps nothing (New Tor Window). */
  privateWindow?: boolean;
  /** An incognito window, which can't go this way and so opens nothing. */
  shut?: boolean;
  /** The onion version the active page says it has. */
  onionVersion?: string;
}

/** Something to say about a tab's subtitles, with a button for what can be done about it. */
export interface SubtitlesNote {
  title: string;
  text: string;
  action?: 'anyway' | 'live' | 'file' | 'settings';
  /** The subtitles the video has already, as its player names them. */
  names?: string[];
}

export interface SubtitlesView {
  tabId: string;
  kind: 'live' | 'file';
  phase: 'starting' | 'live' | 'making' | 'ask' | 'done' | 'problem';
  /** 0 to 1, when the video's length is known. */
  progress?: number;
  /** More than 0 once there is something to save. */
  words: number;
  /** The code of the language spoken, once it's known. */
  language?: string;
  translate?: boolean;
  note?: SubtitlesNote;
}

/** What Settings › Subtitles shows. */
export interface SubtitlesSettings {
  prefs: import('./subtitles').SubtitlePrefs;
  status: import('./subtitles').SubtitlesStatus;
  /** The model being downloaded, or why it couldn't be. */
  download?: SubtitlesDownload;
}
export type SubtitlesDownload = Extract<import('./subtitles').SubtitlesSay, { op: 'download' }>;

export type PaletteMode = 'new-tab' | 'navigate' | 'split';

export interface PeekState {
  url: string;
  title: string;
  /** Where the peek page sits, so the sidebar UI can draw its toolbar right above it. */
  bounds: { x: number; y: number; width: number; height: number };
}

export type DropTarget =
  | { zone: 'favorites'; beforeTabId?: string }
  | { zone: 'today'; beforeTabId?: string }
  /** In pinned, `beforeTabId` may also be a folder's id. */
  | { zone: 'pinned'; folderId?: string; beforeTabId?: string };

/**
 * A place in any Space, for Settings → Tabs & Spaces. `beforeId` is a tab (or, in pinned, a folder)
 * in that list; without it, or when it isn't there, the item goes at the end.
 */
export type TabPlacement =
  /** `spaceId` says whose favorites when each Space has its own; the active Space's without it. */
  | { zone: 'favorites'; spaceId?: string; beforeId?: string }
  | { zone: 'today'; spaceId: string; beforeId?: string }
  | { zone: 'pinned'; spaceId: string; folderId?: string; beforeId?: string };

/** What a Flechinha's toolbar shows. */
export interface FlechinhaState {
  /** Empty until something has been opened. */
  url: string;
  title: string;
  favicon?: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** The active Space's colour, darkened in dark mode; the toolbar wears it. */
  tint: string;
  glass?: boolean;
  glassStrength?: GlassStrength;
  /** Where "Open in Flecha" puts the page. */
  space: { name: string; emoji?: string };
  searchEngineName: string;
  /** What the key does on this page; no key without it. */
  signIn?: SignInKind;
}

/** A Flechinha toolbar's bridge: the small window for links from other apps and quick lookups. */
export interface FlechinhaApi {
  onState(cb: (state: FlechinhaState) => void): void;
  /** ⌘L: start editing the address. */
  onEditAddress(cb: () => void): void;
  /** A short confirmation in place of the address ("Link copied"). */
  onFlash(cb: (message: string) => void): void;
  ready(): void;
  back(): void;
  forward(): void;
  reload(): void;
  stop(): void;
  /** A URL or a search, resolved like the command bar. */
  navigate(input: string): void;
  copyLink(): void;
  /** The key: fills the page's password, suggests one or pastes the code, by its `signIn`. */
  signIn(): void;
  /** Moves the page into the main window as a Today tab and closes the Flechinha. */
  openInFlecha(): void;
  close(): void;
}

/** What the settings page shows. */
export interface SettingsView {
  adBlock: boolean;
  /** The warning before dangerous sites, and how its lists are doing. */
  unsafeSites: UnsafeSitesView;
  searchEngine: SearchEngineId;
  searchEngines: Array<{ id: SearchEngineId; name: string }>;
  /** For display only, with the home folder shortened to ~. */
  downloadsFolder: string;
  askWhereToSave: boolean;
  /** Undefined where the computer can't (macOS only). */
  fastDownloads?: boolean;
  defaultBrowser: { isDefault: boolean; canSet: boolean };
  /** Edited as text: one `label origin` per line. */
  environments: Array<{ id: string; name: string; targetsText: string }>;
  /** Edited as text: one host pattern per line. */
  consoleBadgeHiddenHosts: string;
  agent: { enabled: boolean; endpoint?: string; token?: string; /** Where agents search: the person's engine, or a service, with its address (never its key). */ search: { service: '' | 'brave' | 'searxng'; url?: string } };
  /** Why Flecha's native host (imports, the agent bridge) last failed; undefined while it works. */
  hostError?: string;
  theme: 'system' | 'light' | 'dark';
  language: 'auto' | import('./i18n').Language;
  /** The active Space's colour (the light one; the page darkens it in dark mode), for the sidebar. */
  tint: string;
  archiveAfterHours: number;
  sleepAfterHours: number;
  neverSleepSites: string[];
  peekPinnedLinks: boolean;
  peekShiftClick: boolean;
  monochromeIcons: boolean;
  compactFavorites: boolean;
  glass: boolean;
  glassStrength: GlassStrength;
  darkPages: boolean;
  sectionTitles: boolean;
  spaceNameFirst: boolean;
  favoritesPerSpace: boolean;
  restoreWindows: boolean;
  shortcuts: ShortcutInfo[];
  /** Set after recording a shortcut another command had, which lost it. */
  notice?: string;
  openLinksInFlechinha: boolean;
  showLocalServers: boolean;
  ignoredLocalPorts: number[];
  linkRules: LinkRule[];
  /** For the rules' Space menus. */
  spaces: Array<{ id: string; name: string; emoji?: string }>;
  blockThirdPartyCookies: boolean;
  privacy: PrivacySettings;
  cleanLinks: boolean;
  refuseCookieBanners: boolean;
  openDrmInSafari: boolean;
  /** One host per line. */
  drmHosts: string;
  pageSearch: boolean;
  autoPictureInPicture: boolean;
  /** `folder` is for display only. */
  spacesBackup: { enabled: boolean; folder?: string; canChooseFolder: boolean; running: boolean; lastAt?: number; error?: BackupFailure };
}

/** Why a backup of the Spaces failed, in words for Settings. */
export interface BackupFailure {
  message: string;
  /** macOS refused, or may be asking the user: System Settings is where to allow it. */
  privacy?: boolean;
}

export interface UnsafeSitesView {
  on: boolean;
  /** When the lists were last updated; undefined before the first time. */
  updated?: number;
  /** How many sites and pages are on them. */
  count: number;
  /** The last try to update them failed; the next hour tries again. */
  problem?: boolean;
}

/** The downloads folder is only changed through the folder picker, never set directly. */
export type SettingsPatch = Partial<Omit<SettingsView, 'unsafeSites' | 'searchEngines' | 'downloadsFolder' | 'defaultBrowser' | 'agent' | 'shortcuts' | 'notice' | 'spaces' | 'tint' | 'spacesBackup'>> & {
  agentEnabled?: boolean;
  warnUnsafeSites?: boolean;
  /** A search service for agents: a key for Brave, an address for SearXNG; `service: ''` for the engine. */
  agentSearch?: { service: string; value?: string };
  spacesBackupEnabled?: boolean;
  /** An accelerator, null for no shortcut, or 'default' to go back to Flecha's. */
  shortcut?: { id: string; keys: string | null };
  resetShortcuts?: boolean;
  /** One connection's switch, for faster downloads. */
  downloadConnection?: { key: string; on: boolean };
};

/** A key pressed while Settings records a shortcut. */
export interface RecordedKey {
  code: string;
  key: string;
  shift: boolean;
  control: boolean;
  alt: boolean;
  meta: boolean;
}

/** Settings → Tabs & Spaces: favorites and every Space at once, for editing like a bookmarks manager. */
export interface TabsView {
  /** The shared favorites; empty while each Space has its own (then in `spaces`). */
  favorites: string[];
  favoritesPerSpace: boolean;
  spaces: Array<Pick<Space, 'id' | 'name' | 'emoji' | 'color' | 'pinned' | 'today' | 'isolated'> & { favorites: string[] }>;
  activeSpaceId: string;
  tabs: Record<string, Pick<TabInfo, 'id' | 'url' | 'title' | 'customTitle' | 'favicon' | 'homeUrl'> & { open: boolean }>;
  /** Hosts whose icon is cached and served as `favicon://<host>`. */
  faviconHosts: string[];
}

/** What Tidy Tabs did, for `Store.untidyToday` to put back. */
export interface TidyUndo {
  spaceId: string;
  /** The Space's Today tabs before, in order. */
  today: string[];
  /** The folders it made. */
  folders: string[];
  /** The Pinned section was folded away; it opens to show the folders. */
  pinnedCollapsed?: boolean;
}

/** Where a folder can go: the pinned tabs of a Space, optionally inside another folder. */
export interface FolderPlacement {
  spaceId: string;
  folderId?: string;
  beforeId?: string;
}

/** One change made in Settings → Tabs & Spaces. Deleting a folder or a Space asks first, in a native dialog. */
export type TabsEdit =
  | { op: 'renameTab'; tabId: string; title: string }
  | { op: 'setUrl'; tabId: string; url: string }
  | { op: 'move'; tabIds: string[]; to: TabPlacement }
  | { op: 'delete'; tabIds: string[] }
  | { op: 'add'; url: string; title?: string; to: TabPlacement }
  | { op: 'newFolder'; spaceId: string; parentId?: string }
  | { op: 'renameFolder'; folderId: string; name: string }
  | { op: 'deleteFolder'; folderId: string }
  | { op: 'moveFolder'; folderId: string; to: FolderPlacement }
  | { op: 'newSpace' }
  | { op: 'updateSpace'; spaceId: string; name?: string; emoji?: string; color?: string }
  | { op: 'deleteSpace'; spaceId: string }
  | { op: 'moveSpace'; spaceId: string; beforeSpaceId?: string };

export interface TabsEditResult {
  view: TabsView;
  /** The folder or Space just made, so it can be named right away. */
  created?: string;
  /** Why nothing changed, e.g. an address that doesn't parse. */
  error?: string;
}

/** What a right-click on tabs or a folder asks the page to do; the rest happens in main. */
export type TabsMenuAction = 'rename' | 'edit';

/** Chromium's autofill switches that Settings › Passwords shows. */
export type AutofillSetting = 'passwordSaving' | 'addresses' | 'cards';

/** Settings › Passwords: Chromium's switches as they are now, and whether Apple Passwords is installed. */
export interface PasswordsView {
  passwordSaving?: boolean;
  addresses?: boolean;
  cards?: boolean;
  /** Switches a policy or another extension holds, or that this build doesn't have. */
  locked: AutofillSetting[];
  /** The iCloud Passwords extension, which fills from the Passwords app. */
  iCloudPasswords: boolean;
}

export interface SettingsApi {
  get(): Promise<SettingsView>;
  set(patch: SettingsPatch): Promise<SettingsView>;
  chooseDownloadsFolder(): Promise<SettingsView>;
  /**
   * The computer's connections now, the keys of those switched on for faster downloads, and
   * whether macOS keeps Flecha's helper out of the Downloads folder (it asks the first time).
   */
  connections(): Promise<import('./fastDownloads').NetworkState & { on: string[]; folderClosed?: boolean }>;
  makeDefaultBrowser(): Promise<SettingsView>;
  newAgentToken(): Promise<SettingsView>;
  copy(text: string): Promise<void>;
  openBoosts(): Promise<void>;
  /** Plays the welcome tour again in the browser window. */
  showTour(): Promise<void>;
  /** Other browsers on this Mac with bookmarks or history to bring over. */
  detectBrowsers(): Promise<DetectedBrowser[]>;
  /** Imports one of the browsers `detectBrowsers` found, by id. */
  importBrowser(id: string): Promise<ImportResult>;
  /** Tries a browser's cookies again after a refused keychain prompt, leaving the rest as it is. */
  importBrowserCookies(id: string): Promise<ImportResult>;
  /** Imports the bookmarks in a file exported from any browser as HTML, given its text. */
  importBookmarksFile(html: string, fileName?: string): Promise<ImportResult>;
  /** System Settings at Full Disk Access, which Safari's import needs. */
  openFullDiskAccess(): Promise<void>;
  passwords(): Promise<PasswordsView>;
  setAutofill(key: AutofillSetting, on: boolean): Promise<PasswordsView>;
  /** Chromium's password manager in a tab: saved passwords and passkeys, or its import. */
  openPasswords(page: 'passwords' | 'import'): Promise<void>;
  /** The Passwords app, on macOS. */
  openApplePasswords(): Promise<void>;
  /** The iCloud Passwords extension's Web Store page, in a tab. */
  installICloudPasswords(): Promise<void>;
  /** Bitwarden's Web Store page, in a tab. */
  getPasswordManager(): Promise<void>;
  onPane(cb: (pane: string) => void): void;
  /** ⌘F while Settings is in front: focus its search field. */
  onFind(cb: () => void): void;
  /** Something the background shows here changed on its own (the agent bridge, the native host); `get` again. */
  onChange(cb: () => void): void;
  /** While recording, every key goes to `onKey` instead of the page or the menus. */
  recordShortcut(recording: boolean): Promise<void>;
  onKey(cb: (key: RecordedKey) => void): void;
  tabs(): Promise<TabsView>;
  editTabs(edit: TabsEdit): Promise<TabsEditResult>;
  /** The native menu for tabs (`tabIds`) or one folder: Move to…, Delete and, with `context`, Rename and Edit Address. */
  tabsMenu(request: { tabIds?: string[]; folderId?: string; context?: boolean }): Promise<TabsMenuAction | undefined>;
  /** The pane redraws whenever the sidebar changes something. */
  onTabs(cb: (view: TabsView) => void): void;
  /** Opens a tab in the browser window. */
  showTab(tabId: string): Promise<void>;
  /** The macOS emoji picker, for a Space's icon. */
  showEmojiPanel(): Promise<void>;
  /** Settings → Archive: archived tabs, newest first. */
  archive(): Promise<ArchivedTab[]>;
  /** Reopens archived tabs (as Today tabs) or forgets them; `clear` forgets them all. Resolves with what's left. */
  editArchive(edit: { op: 'reopen' | 'remove'; closedAt: number; url: string } | { op: 'clear' }): Promise<ArchivedTab[]>;
  onArchive(cb: (archive: ArchivedTab[]) => void): void;
  /** Snoozed tabs, the next one back first, in the Archive pane too. */
  snoozed(): Promise<SnoozedTab[]>;
  /** Opens a snoozed tab now, or cancels: it goes to the archive. Resolves with what's left. */
  editSnoozed(edit: { op: 'open' | 'cancel'; id: string }): Promise<SnoozedTab[]>;
  onSnoozed(cb: (snoozed: SnoozedTab[]) => void): void;
  /** Settings → Privacy: clears browsing data from the last `sinceHours` (0: all time), every Space included. */
  clearBrowsingData(request: { sinceHours: number; history: boolean; cookies: boolean; cache: boolean }): Promise<void>;
  /** Settings → Privacy: the pages kept to find them by meaning. */
  pageSearch(): Promise<PageSearchStatus>;
  erasePageSearch(): Promise<PageSearchStatus>;
  /** Settings › Coding Agents: every session that used Flecha, the latest first. */
  agentSessions(): Promise<AgentSessionView[]>;
  blockAgent(sessionId: string, block: boolean): Promise<void>;
  /** Forgets what one session did, or all of them; blocks stay. */
  forgetAgents(sessionId?: string): Promise<void>;
  closeAgentTabs(sessionId: string): Promise<void>;
  /** Opens a page whose tab was closed. */
  reopenAgentTab(url: string): Promise<void>;
  onAgents(cb: () => void): void;
  /** Saves every Space, pinned tab and favorite to a file in Downloads. */
  exportSpaces(): Promise<void>;
  /** Replaces the Spaces with those in an exported file, after asking. */
  importSpaces(json: string): Promise<void>;
  /** The system's folder picker, for the daily backup (macOS). */
  chooseBackupFolder(): Promise<SettingsView>;
  /** Backs the Spaces up now; the view says how it went. */
  backUpNow(): Promise<SettingsView>;
  /** Opens System Settings where macOS keeps which apps may use Documents and iCloud Drive. */
  openPrivacySettings(): Promise<void>;
  /** Settings → Subtitles: looks for whisper.cpp, FFmpeg and models each time. */
  subtitles(): Promise<SubtitlesSettings>;
  setSubtitles(patch: import('./subtitles').SubtitlePrefs): Promise<SubtitlesSettings>;
  /** Downloads one of the models offered, by id; `onSubtitlesDownload` follows it. */
  downloadSubtitlesModel(id: string): Promise<void>;
  cancelSubtitlesDownload(): Promise<void>;
  onSubtitlesDownload(cb: (download: SubtitlesDownload) => void): void;
  /** Deletes a model Flecha downloaded. */
  removeSubtitlesModel(path: string): Promise<void>;
  /** macOS's file picker; nothing when it is cancelled. */
  chooseSubtitlesModel(prompt: string): Promise<string | undefined>;
}

/** The pages kept to find them by meaning, and the local model that reads them. */
export interface PageSearchStatus {
  pages: number;
  /** Those the model hasn't read yet. */
  waiting: number;
  /** Whether Ollama is running. */
  ollama: boolean;
  /** The installed model in use; none when Ollama has none that fits. */
  model?: string;
  /** Whether it works across languages, rather than mostly in English. */
  multilingual?: boolean;
}

/** What "Search my history for…" found. */
export interface FoundPages {
  pages: HistoryEntry[];
  /** The words the model gave, which were looked for. */
  terms: string[];
  /** The model's name. */
  model: string;
}

export interface InstalledExtension {
  id: string;
  name: string;
  icon?: string;
  optionsUrl?: string;
  /** Shown in the sidebar, not only in the site panel. */
  pinned: boolean;
}

/** In the user's order. */
export interface ExtensionsView {
  items: InstalledExtension[];
  collapsed: boolean;
}

export interface FlechaApi {
  /** A window of its own that goes through Tor and keeps nothing. */
  newTorWindow(): void;
  /** The same through the connection normal windows use. */
  newPrivateWindow(): void;
  /** New Tor circuits for every site; in a Tor window, a fresh window too. */
  newIdentity(): void;
  /** A new Tor circuit for the active tab's site. */
  newCircuit(): void;
  openOnionVersion(): void;
  retryConnection(): void;
  checkConnection(): void;
  onExtensions(cb: (view: ExtensionsView) => void): void;
  /** Opens its popup beside `anchor`, in this page's coordinates. */
  openExtension(id: string, name: string, anchor: { x: number; y: number; width: number; height: number }): void;
  extensionMenu(id: string): void;
  moveExtension(id: string, beforeId?: string): void;
  setExtensionsCollapsed(collapsed: boolean): void;
  onState(cb: (state: UiState) => void): void;
  onPalette(cb: (mode: PaletteMode) => void): void;
  /** Main asks the sidebar to open the Space editor (new Space, menu, shortcut). */
  onEditSpace(cb: (spaceId: string) => void): void;
  /** Main asks the sidebar to start renaming a tab in place. */
  onRenameTab(cb: (tabId: string) => void): void;
  onPeek(cb: (peek: PeekState | null) => void): void;
  /** The page in a Peek has a sign-in or sign-up form, or no longer; no address when it's in a frame of the page. */
  onPeekSignIn(cb: (url: string | null | undefined, kind?: SignInKind) => void): void;
  /** `started` is set when this update is a new download beginning. */
  onDownloads(cb: (items: DownloadInfo[], started?: DownloadInfo) => void): void;
  /** A Space's note changed (typed in another window, or a page added to it): its whole text now. `from` is the editor that wrote it. */
  onSpaceNote(cb: (spaceId: string, text: string, from?: string) => void): void;
  ready(): void;
  searchHistory(query: string): Promise<HistoryEntry[]>;
  /** Pages you have seen whose meaning is near the query; none unless Settings → Privacy has that on. */
  searchPages(query: string): Promise<HistoryEntry[]>;
  /** Pages of the history that fit a description, with words from the chosen AI model; rejects with what to do when there's none. */
  findInHistory(description: string, signal: AbortSignal): Promise<FoundPages>;
  /** Most visited sites, one per host. */
  topSites(): Promise<HistoryEntry[]>;
  /** An installed app's icon as a data URL, by its name in /Applications. */
  appIcon(name: string): Promise<string | undefined>;
  /** During the welcome tour, shortcuts you press are reported here instead of acting. */
  onTourKey(cb: (command: string) => void): void;
  /** Other browsers with bookmarks or history to import. */
  detectBrowsers(): Promise<DetectedBrowser[]>;
  /** Imports one of the browsers `detectBrowsers` found, by id. */
  importBrowser(id: string): Promise<ImportResult>;
  /** Tries a browser's cookies again after a refused keychain prompt, leaving the rest as it is. */
  importBrowserCookies(id: string): Promise<ImportResult>;
  newTab(input: string): void;
  navigate(input: string): void;
  activate(tabId: string): void;
  close(tabId: string): void;
  goHome(tabId: string): void;
  back(): void;
  forward(): void;
  reload(): void;
  switchSpace(spaceId: string): void;
  /** Puts a Space before another in the switcher, or last; ⌃1…⌃9 follow the order. */
  moveSpace(spaceId: string, beforeSpaceId?: string): void;
  newSpace(): void;
  updateSpace(spaceId: string, patch: { name?: string; emoji?: string; color?: string }): void;
  setPinnedCollapsed(spaceId: string, collapsed: boolean): void;
  setLocalServersCollapsed(collapsed: boolean): void;
  /** A streaming site that needs Widevine DRM came up in the active tab (lib/drm.ts). */
  onDrmSite(cb: (info: { site: string; url: string }) => void): void;
  /** Opens a page in Safari, or copies its link where Flecha can't. */
  openInSafari(url: string): void;
  /** The cursor is in the page's field: macOS's own menu fills it from Apple Passwords. */
  onApplePasswords(cb: () => void): void;
  /** Chromium turned graphics acceleration off until Flecha is started again, or that didn't help (`still`) (lib/graphics.ts). */
  onGraphicsOff(cb: (info: { still: boolean; canRestart: boolean; windowsReopen: boolean }) => void): void;
  /** Quits Flecha and opens it again. Answers only if it is still open: a page or a download held it, or it couldn't be asked. */
  restartFlecha(): Promise<'held' | 'failed'>;
  /** Tabs ⌘- or ⇧-clicked in the sidebar, in sidebar order; ⌘⇧C and ⌥⌘C copy all of them. */
  setTabSelection(tabIds: string[]): void;
  /** A folder at the end of the active Space's pinned tabs. */
  newFolder(): void;
  /** A new folder in the tab's Space, with the tab (pinned first, if it wasn't) inside. */
  moveToNewFolder(tabId: string): void;
  /** Leaves this dev server port out until Settings shows it again. */
  ignoreLocalPort(port: number): void;
  setSpaceIsolated(spaceId: string, isolated: boolean): void;
  deleteSpace(spaceId: string): void;
  tabMenu(tabId: string): void;
  /** Right-clicking the key in the address bar. */
  passwordMenu(): void;
  spaceMenu(spaceId: string): void;
  folderMenu(folderId: string): void;
  /** Moves a folder within the active Space's pinned tabs: into `folderId`, before `beforeId` (a tab or folder). */
  moveFolder(folderId: string, to: { folderId?: string; beforeId?: string }): void;
  toggleFolder(folderId: string): void;
  /** The folder with the tabs of a coding agent's session. */
  agentFolderMenu(sessionId: string): void;
  toggleAgentFolder(sessionId: string): void;
  blockAgent(sessionId: string, block: boolean): void;
  renameFolder(folderId: string, name: string): void;
  /** An emoji in place of the folder icon; empty for the folder icon again. */
  setFolderEmoji(folderId: string, emoji: string): void;
  setTabEmoji(tabId: string, emoji: string): void;
  moveTab(tabId: string, target: DropTarget): void;
  clearToday(): void;
  /** Brings over the Spaces and tabs of Flecha's Electron version. */
  importMenu(): void;
  openPalette(mode: PaletteMode): void;
  closePalette(): void;
  toggleSidebar(): void;
  setSidebarPeek(peek: boolean): void;
  /** Copies text and says so in the address field: "Link copied" unless `message` says otherwise. */
  copyText(text: string, message?: string): void;
  renameTab(tabId: string, title: string): void;
  toggleMute(tabId: string): void;
  /** Puts a tab away until `wakeAt`; without it, asks for a date and time. */
  snoozeTab(tabId: string, wakeAt?: number): void;
  /** Screenshot of the active page, to the clipboard. */
  capturePage(): void;
  clearSiteData(origin: string): void;
  setSitePermission(origin: string, permission: string, decision: 'allow' | 'block' | 'ask'): void;
  /** Leaves a site's cookie banners to you, or goes back to refusing them. */
  leaveCookieBanners(url: string, leave: boolean): void;
  zoom(step: 1 | -1 | 0): void;
  openDevTools(): void;
  /** A short confirmation shown in the address bar ("Link copied"). */
  onFlash(cb: (message: string) => void): void;
  openSettings(pane?: string): void;
  toggleResponsive(): void;
  showConsole(tabId: string): void;
  editBoost(kind: 'script' | 'styles'): void;
  /** The AI window on the page in front (a model on this computer, through Ollama). */
  openAi(task: 'summarize' | 'explain' | 'todos' | 'translate' | 'ask'): void;
  /** Compares tabs there: these, else the ones selected in the sidebar, else the two in split view. */
  compareTabs(tabIds?: string[]): void;
  /** Has a model group the active Space's Today tabs into folders, in a window that shows them first (tidy.html). */
  tidyTabs(): void;
  /** Puts the active Space's tabs back where they were before Tidy Tabs. */
  undoTidyTabs(): void;
  /** The writing window on the text field the cursor is in, with a model on this computer. */
  openWriting(task: 'fix' | 'shorten' | 'friendly' | 'formal' | 'translate'): void;
  openBoostsFolder(): void;
  splitWith(tabId: string, side?: 'left' | 'right', withTabId?: string): void;
  /** The split's halves trade sides. */
  swapSplit(): void;
  /** The window above other apps' windows, or back among them (Chromium build 0045+). */
  toggleStayOnTop(): void;
  /** While a tab is dragged, the sidebar UI covers the page so it can be dropped there. */
  setTabDragging(dragging: boolean): void;
  dropToSplit(tabId: string, side: 'left' | 'right'): void;
  splitNew(input: string): void;
  closePeek(): void;
  openDownload(id: string): void;
  revealDownload(id: string): void;
  cancelDownload(id: string): void;
  /** A file held back: opens Chromium's own list of downloads, where a click keeps it. */
  keepDownload(id: string): void;
  /** A file held back: gone, and off the list. */
  deleteDownload(id: string): void;
  clearDownloads(): void;
  promotePeek(): void;
  finishOnboarding(): void;
  setPreferences(prefs: { theme?: 'system' | 'light' | 'dark'; searchEngine?: SearchEngineId; adBlock?: boolean }): void;
  makeDefaultBrowser(): void;
  /** An empty Flechinha, for a quick lookup. */
  newFlechinha(): void;
  /** The sidebar scrolls to a tab and opens the folders it's in (Reveal Tab in Sidebar). */
  onRevealTab(cb: (tabId: string) => void): void;
  revealTab(tabId?: string): void;
  /** Sends every pinned tab of a Space back to its pinned address. */
  resetSpaceTabs(spaceId: string): void;
  /** The sidebar's media card: play or pause the page, or stop showing the card. */
  mediaControl(tabId: string, action: 'toggle' | 'dismiss'): void;
  /** Subtitles from what the tab plays (the one on screen without an id), as it plays; again, they stop. */
  liveSubtitles(tabId?: string): void;
  /** Subtitles for all of the video in the tab, in one go. */
  makeSubtitles(tabId?: string): void;
  stopSubtitles(): void;
  /** The button of the subtitles card's note. */
  subtitlesAction(action: string): void;
  /** The menu to save them, as .srt or .vtt. */
  subtitlesMenu(): void;
  /** The whole page, not just what's on screen, saved as a PNG in Downloads. */
  captureFullPage(): void;
  /** The page's selected text as a Markdown quote, with a link back. */
  copyQuote(): void;
  /** The active page's article alone, or back to the page. */
  toggleReader(): void;
  /** Dark Mode for the active page's site, or not. */
  toggleDarkSite(): void;
  exportSpaces(): void;
  /** Opens Chromium's list of the site's accounts, on the page's sign-in field. */
  fillPassword(): void;
  /** Puts the cursor in the page's sign-in field and says how macOS fills it from Apple Passwords. */
  applePasswords(): void;
  /** The Passwords app. */
  openApplePasswords(): void;
  /** Types a new strong password in the page's new password fields. */
  suggestPassword(): void;
  /** Types the one-time code found in what you copied, in the page's field for it. */
  pasteCode(): void;
  /** Chromium's password manager, searched for the active tab's site. */
  sitePasswords(): void;
  /** A Space's note, to start editing it. */
  getSpaceNote(spaceId: string): Promise<string>;
  /**
   * Saves an edit of a note: `text` is `base` (what the editor last had from here) with the
   * edit made. Edits made elsewhere meanwhile are kept; resolves with the note as stored, or
   * nothing if the Space is gone. `from` names the editor, which isn't told of its own change as an event.
   */
  editSpaceNote(spaceId: string, base: string, text: string, from: string): Promise<string | undefined>;
  /** The active page's title and address, and the text selected on it, at the end of the active Space's note. */
  addPageToNotes(): void;
  /** The page in front as a folder in Downloads that opens offline, and the window that asks how much of its site. */
  savePage(): void;
  saveSite(): void;
}
