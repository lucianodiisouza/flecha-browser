/**
 * `window.settings` for the Settings page in the Chromium shell: the same SettingsApi that
 * Electron's settings preload exposes, over the hub instead of ipcRenderer. It has to run
 * before ui/settings.ts, which reads `window.settings` as it loads.
 */
import type { ArchivedTab, DetectedBrowser, ImportResult, RecordedKey, SettingsApi, SettingsView, SnoozedTab, TabsMenuAction, TabsView, PageSearchStatus, AgentSessionView, PasswordsView } from '../shared/types';
import type { AskOptions, TabsMenuItem } from './lib/tabManager';
import { cmd, invoke, on } from './client';
import type { NotYet } from './settingsHandlers';
import { askDialog, popupMenu, toast } from './settingsUi';
import { IS_MAC } from './lib/shortcuts';

/** A stub in the background says what isn't ported; the page shows it rather than doing nothing. */
function tellNotYet<T>(result: T): T {
  const note = (result as Partial<NotYet> | undefined)?.notYet;
  if (note) toast(note);
  return result;
}

// ---- recording shortcuts: Electron catches keys in before-input-event; here the page does ----

let recording = false;
const keyListeners: Array<(key: RecordedKey) => void> = [];
const findListeners: Array<() => void> = [];

// Capture on window, so neither the page's own handlers nor its defaults see a key being recorded.
// TODO(chromium): keys Chromium keeps for itself (⌘T, ⌘W, ⌘N, ⌘Q…) never reach a page; recording
// those needs a browser-side hook (a patch, or chrome.commands once Flecha's shortcuts move there).
window.addEventListener(
  'keydown',
  (e) => {
    if (recording) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const key: RecordedKey = { code: e.code, key: e.key, shift: e.shiftKey, control: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
      for (const fn of keyListeners) fn(key);
      return;
    }
    // ⌘F (Ctrl+F on Linux): Electron's Find menu item sends this to Settings; here the page catches it itself.
    if (e.code === 'KeyF' && (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      for (const fn of findListeners) fn();
    }
  },
  true,
);
window.addEventListener('blur', () => setRecording(false));

/** Recording also pauses Flecha's browser-wide shortcuts, so those keys reach this page. */
function setRecording(on: boolean) {
  if (recording === on) return;
  recording = on;
  cmd('settings:recording')(on);
}

// The background (Flecha's ⌘F, say) can ask for the search field too.
on('settings:find', () => {
  for (const fn of findListeners) fn();
});

// "Delete …?" questions from the tab manager, answered with the button's index.
on('settings:ask', async (id: number, options: AskOptions) => {
  cmd('settings:answer')(id, await askDialog(options));
});

const api: SettingsApi = {
  get: () => invoke<SettingsView>('settings:get'),
  set: (patch) => invoke<SettingsView>('settings:set', patch),
  chooseDownloadsFolder: () => invoke<SettingsView>('settings:choose-downloads-folder').then(tellNotYet),
  makeDefaultBrowser: () => invoke<SettingsView>('settings:make-default-browser').then(tellNotYet),
  newAgentToken: () => invoke<SettingsView>('settings:new-agent-token'),
  // Extension pages may write the clipboard themselves (the clipboardWrite permission).
  copy: (text) => navigator.clipboard.writeText(String(text)),
  openBoosts: () => invoke('settings:open-boosts').then(tellNotYet).then(() => undefined),
  showTour: () => invoke('settings:show-tour').then(tellNotYet).then(() => undefined),
  // The same native host calls the tour's import step makes (nativeHost.ts).
  detectBrowsers: () => invoke<DetectedBrowser[]>('detectBrowsers'),
  importBrowser: (id) => invoke<ImportResult>('importBrowser', id),
  importBrowserCookies: (id) => invoke<ImportResult>('importBrowserCookies', id),
  importBookmarksFile: (html, fileName) => invoke<ImportResult>('importBookmarksFile', html, fileName),
  openFullDiskAccess: () => invoke('settings:open-full-disk-access').then(tellNotYet).then(() => undefined),
  passwords: () => invoke<PasswordsView>('settings:passwords'),
  setAutofill: (key, on) => invoke<PasswordsView>('settings:set-autofill', key, on),
  openPasswords: (page) => invoke('settings:open-passwords', page).then(() => undefined),
  openApplePasswords: () => invoke('openApplePasswords').then(() => undefined),
  installICloudPasswords: () => invoke('settings:install-icloud-passwords').then(() => undefined),
  turnOffICloudPasswords: () => invoke<PasswordsView>('settings:turn-off-icloud-passwords'),
  getPasswordManager: () => invoke('settings:get-password-manager').then(() => undefined),
  onPane: (cb) => {
    on('settings:pane', cb);
    window.addEventListener('hashchange', () => location.hash.length > 1 && cb(location.hash.slice(1)));
  },
  onFind: (cb) => void findListeners.push(cb),
  onChange: (cb) => on('settings:changed', cb),
  recordShortcut: async (on) => setRecording(!!on),
  onKey: (cb) => void keyListeners.push(cb),
  tabs: () => invoke<TabsView>('settings:tabs'),
  editTabs: (edit) => invoke('settings:edit-tabs', edit),
  // Electron pops up a native menu; an extension page draws its own, then the background runs the pick.
  tabsMenu: async (request) => {
    const items = await invoke<TabsMenuItem[]>('settings:tabs-menu', request);
    if (!items?.length) return undefined;
    const picked = await popupMenu(items);
    return picked ? invoke<TabsMenuAction | undefined>('settings:tabs-menu-run', picked.run) : undefined;
  },
  onTabs: (cb) => on('settings:tabs', cb),
  showTab: (tabId) => invoke('settings:show-tab', tabId).then(() => undefined),
  showEmojiPanel: () => invoke('settings:emoji-panel').then(tellNotYet).then(() => undefined),
  archive: () => invoke<ArchivedTab[]>('settings:archive'),
  editArchive: (edit) => invoke<ArchivedTab[]>('settings:edit-archive', edit),
  onArchive: (cb) => on('settings:archive', cb),
  snoozed: () => invoke<SnoozedTab[]>('settings:snoozed'),
  editSnoozed: (edit) => invoke<SnoozedTab[]>('settings:edit-snoozed', edit),
  onSnoozed: (cb) => on('settings:snoozed', cb),
  clearBrowsingData: (request) => invoke('settings:clear-browsing-data', request).then(() => undefined),
  pageSearch: () => invoke<PageSearchStatus>('settings:page-search'),
  erasePageSearch: () => invoke<PageSearchStatus>('settings:erase-page-search'),
  agentSessions: () => invoke<AgentSessionView[]>('agents:sessions'),
  blockAgent: (id, block) => invoke('agents:block', id, block).then(() => undefined),
  forgetAgents: (id) => invoke('agents:forget', id).then(() => undefined),
  closeAgentTabs: (id) => invoke('agents:close-tabs', id).then(() => undefined),
  reopenAgentTab: (url) => invoke('agents:reopen', url).then(() => undefined),
  onAgents: (cb) => on('agents:changed', cb),
  exportSpaces: () => invoke('exportSpaces').then(() => undefined),
  importSpaces: (json) => invoke('importSpaces', json).then(() => undefined),
  chooseBackupFolder: () => invoke<SettingsView>('settings:choose-backup-folder'),
  backUpNow: () => invoke<SettingsView>('settings:back-up-now'),
  openPrivacySettings: () => invoke('settings:open-privacy-settings').then(() => undefined),
  subtitles: () => invoke('subtitles:status'),
  setSubtitles: (patch) => invoke('subtitles:set', patch),
  downloadSubtitlesModel: (id) => invoke('subtitles:download', id).then(() => undefined),
  cancelSubtitlesDownload: () => invoke('subtitles:cancel-download').then(() => undefined),
  onSubtitlesDownload: (cb) => on('subtitles:download', cb),
  removeSubtitlesModel: (path) => invoke('subtitles:remove-model', path).then(() => undefined),
  chooseSubtitlesModel: (prompt) => invoke('subtitles:choose-model', prompt),
};

window.settings = api;
