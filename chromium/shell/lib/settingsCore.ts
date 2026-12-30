/**
 * What Settings shows and how it changes the Store, without Node, as the Electron
 * version's Settings window had them, for the Chromium shell's background.
 */
import type { SettingsPatch, SettingsView } from '../../shared/types';
import type { Store } from '../../shared/store';
import { agentSearch } from './agentResearch';
import { isLanguage, t } from '../../shared/i18n';
import { SEARCH_ENGINES } from './url';
import { sanitize as sanitizeEnvironments } from './environments';
import { parseHostPatterns } from './consoleBadge';
import { folderLabel } from './spacesBackup';
import { IS_MAC, SHORTCUTS, SPACE_MODIFIER, displayKeys, isShortcutId, keysFor, sameKeys, shortcutList } from './shortcuts';
import { DRM_HOSTS, parseDrmHosts } from './drm';
import { SLEEP_AFTER_HOURS } from './tabSleep';

/** A modifier and a key, or a function key alone: "Alt+Cmd+K", "F5". */
const ACCELERATOR = /^((Ctrl|Alt|Shift|Cmd)\+){1,4}[^+]+$|^F\d{1,2}$/;

/** What the view needs from the browser it runs in. */
export interface SettingsEnvironment {
  /** For display only, with the home folder shortened to ~. */
  downloadsFolder: string;
  defaultBrowser: SettingsView['defaultBrowser'];
  agentEndpoint?: string;
  /** How the lists of dangerous sites are doing. */
  unsafeSites?: SettingsView['unsafeSites'];
  /** Why Flecha's native host last failed to start or stopped. */
  hostError?: string;
  /** The Spaces are being backed up right now. */
  backingUp?: boolean;
}

/** What a change does outside the Store; each browser does these its own way. */
export interface SettingsEffects {
  theme(theme: NonNullable<SettingsView['theme']>): void;
  agent(enabled: boolean): Promise<void>;
  adBlock(enabled: boolean): Promise<void>;
  /** Chromium's third-party cookie blocking. */
  thirdPartyCookies?(block: boolean): Promise<void>;
  /** Turns the daily backup on, after asking for its folder, or off. */
  spacesBackup?(enabled: boolean): Promise<void>;
}

export function settingsView(store: Store, env: SettingsEnvironment): SettingsView {
  const s = store.state;
  return {
    adBlock: s.adBlock !== false,
    unsafeSites: env.unsafeSites ?? { on: s.warnUnsafeSites !== false, count: 0 },
    searchEngine: s.searchEngine ?? 'google',
    downloadsFolder: env.downloadsFolder,
    askWhereToSave: !!s.askWhereToSave,
    fastDownloads: IS_MAC ? !!s.fastDownloads : undefined,
    defaultBrowser: env.defaultBrowser,
    theme: s.theme ?? 'system',
    language: isLanguage(s.language) ? s.language : 'auto',
    tint: (s.spaces.find((sp) => sp.id === s.activeSpaceId) ?? s.spaces[0])?.color ?? '#cdd9f7',
    archiveAfterHours: s.archiveAfterHours ?? 12,
    sleepAfterHours: s.sleepAfterHours ?? SLEEP_AFTER_HOURS,
    neverSleepSites: s.neverSleepSites ?? [],
    peekPinnedLinks: s.peekPinnedLinks !== false,
    peekShiftClick: s.peekShiftClick !== false,
    monochromeIcons: !!s.monochromeIcons,
    compactFavorites: !!s.compactFavorites,
    glass: !!s.glass,
    glassStrength: s.glassStrength ?? 'normal',
    darkPages: !!s.darkPages,
    sectionTitles: s.sectionTitles !== false,
    spaceNameFirst: !!s.spaceNameFirst,
    favoritesPerSpace: !!s.favoritesPerSpace,
    restoreWindows: s.restoreWindows !== false,
    shortcuts: shortcutList(s),
    openLinksInFlechinha: s.openLinksInFlechinha !== false,
    showLocalServers: s.showLocalServers !== false,
    ignoredLocalPorts: s.ignoredLocalPorts ?? [],
    linkRules: s.linkRules ?? [],
    spaces: s.spaces.map((sp) => ({ id: sp.id, name: sp.name, emoji: sp.emoji })),
    blockThirdPartyCookies: !!s.blockThirdPartyCookies,
    privacy: { ...s.privacy, noPings: s.privacy?.noPings !== false },
    cleanLinks: s.cleanLinks !== false,
    refuseCookieBanners: !!s.refuseCookieBanners,
    openDrmInSafari: !!s.openDrmInSafari,
    drmHosts: (s.drmHosts ?? DRM_HOSTS).join('\n'),
    pageSearch: !!s.pageSearch,
    autoPictureInPicture: s.autoPictureInPicture !== false,
    agent: {
      enabled: !!s.agent?.enabled,
      endpoint: env.agentEndpoint,
      token: s.agent?.enabled ? s.agent.token : undefined,
      search: { service: s.agent?.search?.service ?? '', url: s.agent?.search?.service === 'searxng' ? s.agent.search.url : undefined },
    },
    hostError: env.hostError,
    spacesBackup: {
      enabled: !!s.spacesBackup?.enabled,
      folder: s.spacesBackup?.folder && folderLabel(s.spacesBackup.folder),
      canChooseFolder: IS_MAC,
      running: !!env.backingUp,
      lastAt: s.spacesBackup?.lastAt,
      error: s.spacesBackup?.error,
    },
    environments: (s.environments ?? []).map((e) => ({
      id: e.id,
      name: e.name,
      targetsText: e.targets.map((t) => `${t.label} ${t.origin}`).join('\n'),
    })),
    consoleBadgeHiddenHosts: (s.consoleBadgeHiddenHosts ?? []).join('\n'),
    searchEngines: Object.entries(SEARCH_ENGINES).map(([id, e]) => ({ id: id as keyof typeof SEARCH_ENGINES, name: e.name })),
  };
}

/** Records one shortcut. A command that had the same keys loses them, and the notice says so. */
export function setShortcut(store: Store, id: string, keys: string | null): string | undefined {
  if (!isShortcutId(id)) return undefined;
  if (keys === 'default') {
    store.setKeybinding(id, undefined);
    return undefined;
  }
  if (keys !== null && !ACCELERATOR.test(keys)) return undefined;
  // ⌘1…⌘9 and ⌃1…⌃9 (Ctrl and Alt on Linux) pick tabs and Spaces.
  if (keys && new RegExp(`^(Cmd|Ctrl|${SPACE_MODIFIER})\\+\\d$`).test(keys)) return t('{keys} already goes to a tab or Space.', { keys: displayKeys(keys) });
  let notice: string | undefined;
  if (keys) {
    for (const other of SHORTCUTS) {
      const otherKeys = keysFor(store.state, other.id);
      if (other.id !== id && otherKeys && sameKeys(otherKeys, keys)) {
        store.setKeybinding(other.id, null);
        notice = t('{keys} was “{command}”, which now has no shortcut.', { keys: displayKeys(keys), command: t(other.label) });
      }
    }
  }
  const fallback = SHORTCUTS.find((s) => s.id === id)!.keys;
  store.setKeybinding(id, keys && sameKeys(keys, fallback) ? undefined : keys);
  return notice;
}

/** Applies a change from the page. Resolves with a notice to show, if any. */
export async function applySettings(store: Store, patch: SettingsPatch, effects: SettingsEffects): Promise<string | undefined> {
  let notice: string | undefined;
  if (patch.language) store.setLanguage(patch.language);
  if (patch.resetShortcuts) store.resetKeybindings();
  if (patch.shortcut) notice = setShortcut(store, String(patch.shortcut.id), patch.shortcut.keys === null ? null : String(patch.shortcut.keys));
  // Ignore ids that aren't in the list rather than storing garbage.
  if (patch.searchEngine && patch.searchEngine in SEARCH_ENGINES) {
    store.setSearchEngine(patch.searchEngine);
  }
  if (patch.environments !== undefined) store.setEnvironments(sanitizeEnvironments(patch.environments));
  if (typeof patch.consoleBadgeHiddenHosts === 'string') store.setConsoleBadgeHiddenHosts(parseHostPatterns(patch.consoleBadgeHiddenHosts));
  if (patch.askWhereToSave !== undefined) store.setDownloads({ askWhereToSave: patch.askWhereToSave });
  if (patch.fastDownloads !== undefined) store.setFastDownloads({ on: !!patch.fastDownloads });
  if (patch.downloadConnection) store.setFastDownloads({ connection: { key: String(patch.downloadConnection.key), on: !!patch.downloadConnection.on } });
  if (patch.theme || patch.peekPinnedLinks !== undefined || patch.peekShiftClick !== undefined || patch.monochromeIcons !== undefined || patch.compactFavorites !== undefined || patch.glass !== undefined || patch.glassStrength !== undefined || patch.darkPages !== undefined || patch.sectionTitles !== undefined || patch.spaceNameFirst !== undefined || patch.restoreWindows !== undefined) {
    store.setPreferences({
      theme: patch.theme,
      peekPinnedLinks: patch.peekPinnedLinks,
      peekShiftClick: patch.peekShiftClick,
      monochromeIcons: patch.monochromeIcons,
      compactFavorites: patch.compactFavorites,
      glass: patch.glass,
      glassStrength: patch.glassStrength,
      darkPages: patch.darkPages,
      sectionTitles: patch.sectionTitles,
      spaceNameFirst: patch.spaceNameFirst,
      restoreWindows: patch.restoreWindows,
    });
    effects.theme(store.state.theme ?? 'system');
  }
  if (patch.openLinksInFlechinha !== undefined) store.setOpenLinksInFlechinha(patch.openLinksInFlechinha);
  // Favorites that go away (copies merged back into one row) close with the next sync.
  if (patch.favoritesPerSpace !== undefined) store.setFavoritesPerSpace(!!patch.favoritesPerSpace);
  if (patch.showLocalServers !== undefined || patch.ignoredLocalPorts !== undefined) {
    store.setLocalServers({ show: patch.showLocalServers, ignoredPorts: patch.ignoredLocalPorts });
  }
  if (patch.autoPictureInPicture !== undefined) store.setAutoPictureInPicture(patch.autoPictureInPicture);
  if (typeof patch.archiveAfterHours === 'number') store.setArchiveAfter(patch.archiveAfterHours);
  if (patch.sleepAfterHours !== undefined || patch.neverSleepSites !== undefined) {
    store.setSleep({ afterHours: patch.sleepAfterHours, neverSites: patch.neverSleepSites });
  }
  if (patch.linkRules !== undefined) store.setLinkRules(patch.linkRules);
  if (patch.openDrmInSafari !== undefined) store.setDrm({ openInSafari: !!patch.openDrmInSafari });
  if (typeof patch.drmHosts === 'string') store.setDrm({ hosts: parseDrmHosts(patch.drmHosts) ?? null });
  if (patch.blockThirdPartyCookies !== undefined) {
    store.setBlockThirdPartyCookies(patch.blockThirdPartyCookies);
    await effects.thirdPartyCookies?.(!!patch.blockThirdPartyCookies).catch((err) => console.error('Third-party cookies setting failed', err));
  }
  // features/privacy.ts follows state.privacy itself.
  if (patch.privacy) store.setPrivacy(patch.privacy);
  if (patch.cleanLinks !== undefined) store.setCleanLinks(patch.cleanLinks);
  // features/refuseCookies.ts follows it.
  if (patch.refuseCookieBanners !== undefined) store.setRefuseCookieBanners(patch.refuseCookieBanners);
  if (patch.pageSearch !== undefined) store.setPageSearch(patch.pageSearch);
  if (patch.agentEnabled !== undefined) {
    store.setAgent({ enabled: patch.agentEnabled, token: store.state.agent?.token || newToken() });
    await effects.agent(patch.agentEnabled).catch((err) => console.error('Agent bridge failed', err));
  }
  if (patch.warnUnsafeSites !== undefined) store.setWarnUnsafeSites(!!patch.warnUnsafeSites);
  if (patch.agentSearch !== undefined) {
    const search = agentSearch(patch.agentSearch?.service, patch.agentSearch?.value);
    store.setAgent({ enabled: !!store.state.agent?.enabled, token: store.state.agent?.token ?? '', search });
    if (patch.agentSearch?.service && !search) notice = patch.agentSearch.service === 'brave' ? 'This isn’t a Brave Search API key.' : 'This isn’t the address of a SearXNG server.';
  }
  if (patch.spacesBackupEnabled !== undefined) await effects.spacesBackup?.(!!patch.spacesBackupEnabled);
  if (patch.adBlock !== undefined) {
    store.setAdBlock(patch.adBlock);
    await effects.adBlock(patch.adBlock).catch((err) => console.error('Ad blocker failed', err));
  }
  return notice;
}

/** A fresh agent token. The bridge reads the token on every request, so the old one stops working right away. */
export function renewAgentToken(store: Store) {
  store.setAgent({ enabled: !!store.state.agent?.enabled, token: newToken() });
}

/** 24 random bytes, base64url, as Node's `randomBytes(24).toString('base64url')` gave. */
function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
