import type { ArchivedTab, DetectedBrowser, LinkRule, RecordedKey, SettingsApi, SettingsView, SnoozedTab, PageSearchStatus, AutofillSetting, PasswordsView } from '../../shared/types';
import { browserDetail, importSummary, needsFullDiskAccess } from './browserImport.js';
import { ICONS, type IconName } from './icons.js';
import { setupSubtitlesPane } from './subtitlesPane.js';
import { setupAgentsPane } from './agentsPane.js';
import { locale, t, tMessage, tn } from '../../shared/i18n';
import { setupTabsPane } from './tabsPane.js';
import { setupTorrentSettings } from './torrentSettings.js';
import { IS_MAC, IS_WINDOWS } from '../lib/shortcuts';
import { reducedTransparency, shownTint, wearGlass } from './glass.js';
import { finder, fold, readableHost, readableUrl } from '../../shared/unicode.ts';
import { momentLabel } from '../lib/snooze';
import { askDialog } from '../settingsUi';

/** Yes or no in Settings' own dialog: the destructive button first, Cancel the default. */
const confirmed = async (message: string, detail: string, yes: string) =>
  (await askDialog({ message, detail, buttons: [yes, 'Cancel'], defaultId: 1, cancelId: 1 })) === 0;

declare global {
  interface Window {
    settings: SettingsApi;
  }
}

const api = window.settings;

function icon(name: IconName) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', '0 0 16 16');
  el.innerHTML = `<path d="${ICONS[name]}"/>`;
  return el;
}

setupTabsPane(icon);
const agentsPane = setupAgentsPane(icon, () => document.getElementById('newAgentToken')!.click());
setupTorrentSettings();
setupSubtitlesPane(confirmed);

for (const el of document.querySelectorAll<HTMLElement>('i[data-icon]')) el.replaceWith(icon(el.dataset.icon as IconName));

// ---- navigation: one pane at a time, like System Settings ----------------------

let lastShown = 'general';

/** A pane by its name; `agents/<session>` also unfolds that session. */
function showPane(where: string) {
  closeSearch();
  const [name, session] = where.split('/');
  if (name === 'agents' && session) void agentsPane.show(decodeURIComponent(session));
  const item = document.querySelector<HTMLElement>(`.nav-item[data-pane="${name}"]`) ?? document.querySelector<HTMLElement>('.nav-item')!;
  for (const el of document.querySelectorAll<HTMLElement>('.nav-item')) el.classList.toggle('selected', el === item);
  for (const pane of document.querySelectorAll<HTMLElement>('.pane')) pane.hidden = pane.dataset.pane !== item.dataset.pane;
  document.getElementById('pane-title')!.textContent = item.textContent!.trim();
  try {
    lastShown = item.dataset.pane!;
    localStorage.setItem('pane', item.dataset.pane!);
  } catch {
    // Remembering the pane is a nicety.
  }
}

for (const item of document.querySelectorAll<HTMLElement>('.nav-item')) item.addEventListener('click', () => showPane(item.dataset.pane!));
let lastPane = 'general';
try {
  lastPane = localStorage.getItem('pane') ?? lastPane;
} catch {
  // Private storage can be unavailable.
}
// A pane asked for by the menu (Help → Keyboard Shortcuts) wins over the last one used.
showPane(location.hash.slice(1) || lastPane);
api.onPane(showPane);

// ---- search: every setting, shortcut and pane, found by any word -------------------------

const search = document.getElementById('search') as HTMLInputElement;
const results = document.getElementById('search-results')!;

interface SearchHit {
  pane: HTMLElement;
  /** The row to scroll to and highlight; the pane itself when the pane's name matched. */
  target?: HTMLElement;
  title: string;
  detail: string;
}

/** Read from the page each time, so settings drawn later (shortcuts, projects) are found too. */
function searchIndex(): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const pane of document.querySelectorAll<HTMLElement>('.pane[data-pane]')) {
    const item = document.querySelector<HTMLElement>(`.nav-item[data-pane="${pane.dataset.pane}"]`);
    if (!item) continue;
    const about = [...pane.querySelectorAll('.lead, .footnote')].map((p) => p.textContent!.trim().replace(/\s+/g, ' ')).join(' ');
    hits.push({ pane: item, title: item.textContent!.trim(), detail: about });
    for (const row of pane.querySelectorAll<HTMLElement>('.row, .theme-card')) {
      const title = row.querySelector('strong, .shortcut-label')?.textContent?.trim() ?? row.textContent!.trim();
      const detail = row.querySelector('small')?.textContent?.trim() ?? row.querySelector('kbd, .keycap')?.textContent?.trim() ?? '';
      if (title) hits.push({ pane: item, target: row, title, detail });
    }
  }
  return hits;
}

function runSearch() {
  const words = fold(search.value).split(/\s+/).filter(Boolean);
  if (!words.length) return closeSearch();
  // Settings whose name matches come first, then those whose description does, then whole panes.
  const rank = (hit: SearchHit) => (words.every((w) => fold(hit.title).includes(w)) ? 0 : hit.target ? 1 : 2);
  const matches = searchIndex()
    .filter((hit) => {
      const text = fold(`${hit.title} ${hit.detail} ${hit.pane.textContent}`);
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => rank(a) - rank(b));
  // Panes without a match fade, like System Settings.
  for (const item of document.querySelectorAll<HTMLElement>('.nav-item')) {
    item.classList.toggle('no-match', !matches.some((m) => m.pane === item));
    item.classList.remove('selected');
  }
  for (const pane of document.querySelectorAll<HTMLElement>('.pane')) pane.hidden = pane !== results;
  document.getElementById('pane-title')!.textContent = t('Search');
  results.replaceChildren(
    ...(matches.length
      ? matches.slice(0, 40).map((hit, i) => {
          const row = document.createElement('button');
          row.className = `result${i === 0 ? ' first' : ''}`;
          const icon = hit.pane.querySelector('.nav-icon')!.cloneNode(true);
          const text = document.createElement('span');
          text.className = 'result-text';
          const title = Object.assign(document.createElement('strong'), { textContent: hit.title });
          const where = Object.assign(document.createElement('small'), {
            textContent: hit.target ? `${hit.pane.textContent!.trim()}${hit.detail ? ` · ${hit.detail}` : ''}` : `${t('{name} pane', { name: hit.title })}${hit.detail ? ` · ${hit.detail}` : ''}`,
          });
          text.append(title, where);
          row.append(icon, text);
          row.addEventListener('click', () => reveal(hit));
          return row;
        })
      : [Object.assign(document.createElement('p'), { className: 'no-results', textContent: t('No settings match “{query}”.', { query: search.value.trim() }) })]),
  );
  results.hidden = false;
}

function closeSearch() {
  // Runs from showPane at startup too, before `results` above is set.
  const results = document.getElementById('search-results')!;
  if (results.hidden) return;
  results.hidden = true;
  for (const item of document.querySelectorAll<HTMLElement>('.nav-item')) item.classList.remove('no-match');
}

/** Goes to the setting and points it out for a moment. */
function reveal(hit: SearchHit) {
  showPane(hit.pane.dataset.pane!);
  if (!hit.target) return;
  hit.target.scrollIntoView({ block: 'center' });
  hit.target.classList.remove('found');
  void hit.target.offsetWidth;
  hit.target.classList.add('found');
}

search.addEventListener('input', runSearch);
search.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') results.querySelector<HTMLButtonElement>('.result')?.click();
  if (e.key === 'Escape') {
    search.value = '';
    closeSearch();
    showPane(lastShown);
  }
});
// ⌘F, as in System Settings (the app menu's Find sends it here while Settings is in front).
api.onFind(() => {
  // On Tabs & Spaces, ⌘F searches the tabs instead.
  const tabSearch = document.getElementById('tm-search') as HTMLInputElement | null;
  const field = tabSearch && tabSearch.offsetParent ? tabSearch : search;
  field.focus();
  field.select();
});
const adBlock = document.getElementById('adBlock') as HTMLInputElement;
const warnUnsafeSites = document.getElementById('warnUnsafeSites') as HTMLInputElement;
const searchEngine = document.getElementById('searchEngine') as HTMLSelectElement;
const downloadsFolder = document.getElementById('downloadsFolder')!;
const askWhereToSave = document.getElementById('askWhereToSave') as HTMLInputElement;
const makeDefault = document.getElementById('makeDefault') as HTMLButtonElement;
const defaultStatus = document.getElementById('defaultBrowserStatus')!;

type EnvironmentDraft = SettingsView['environments'][number];
let environments: EnvironmentDraft[] = [];
const environmentList = document.getElementById('environmentList')!;

function renderEnvironments() {
  environmentList.replaceChildren(
    ...environments.map((env, i) => {
      const card = document.createElement('div');
      card.className = 'card env-card';
      const name = Object.assign(document.createElement('input'), { value: env.name, placeholder: t('Project name'), className: 'env-name' });
      const targets = Object.assign(document.createElement('textarea'), {
        value: env.targetsText,
        placeholder: 'local http://localhost:3000\nstaging https://staging.example.com\nprod https://example.com',
        rows: 3,
        spellcheck: false,
        className: 'env-targets',
      });
      const remove = Object.assign(document.createElement('button'), { className: 'icon-button', title: t('Remove project') });
      remove.append(icon('close'));
      name.addEventListener('change', () => saveEnvironments({ ...env, name: name.value }, i));
      targets.addEventListener('change', () => saveEnvironments({ ...env, targetsText: targets.value }, i));
      remove.addEventListener('click', () => {
        environments.splice(i, 1);
        void persistEnvironments();
      });
      const header = document.createElement('div');
      header.className = 'env-header';
      header.append(name, remove);
      card.append(header, targets);
      return card;
    }),
  );
}

function saveEnvironments(updated: EnvironmentDraft, index: number) {
  environments[index] = updated;
  void persistEnvironments();
}

async function persistEnvironments() {
  // Drafts without a valid URL yet stay on screen; the main process only keeps complete ones.
  const drafts = environments;
  const view = await api.set({ environments: drafts });
  environments = drafts.map((d) => view.environments.find((e) => e.id === d.id) ?? d);
  renderEnvironments();
}

document.getElementById('addEnvironment')!.addEventListener('click', () => {
  environments.push({ id: crypto.randomUUID(), name: '', targetsText: '' });
  renderEnvironments();
  environmentList.querySelector<HTMLInputElement>('.env-card:last-child .env-name')?.focus();
});

// ---- console errors: hosts whose tabs get no badge ---------------------------------------

// ---- Streaming sites: opened in Safari, which only a Mac has ---------------------------------

const openDrmInSafari = document.getElementById('openDrmInSafari') as HTMLInputElement;
const drmHosts = document.getElementById('drmHosts') as HTMLTextAreaElement;
document.getElementById('drmSection')!.hidden = !IS_MAC;
openDrmInSafari.addEventListener('change', async () => render(await api.set({ openDrmInSafari: openDrmInSafari.checked })));
drmHosts.addEventListener('change', async () => {
  const view = await api.set({ drmHosts: drmHosts.value });
  // As it was understood, not as it was typed.
  drmHosts.value = view.drmHosts;
  render(view);
});

const consoleBadgeHiddenHosts = document.getElementById('consoleBadgeHiddenHosts') as HTMLTextAreaElement;
consoleBadgeHiddenHosts.addEventListener('change', async () => {
  const view = await api.set({ consoleBadgeHiddenHosts: consoleBadgeHiddenHosts.value });
  // Show what was kept: tidied, and without anything that isn't a host.
  consoleBadgeHiddenHosts.value = view.consoleBadgeHiddenHosts;
  render(view);
});

// ---- import: the tour's import step, for any time after it -----------------------------

const browserList = document.getElementById('browserList')!;
let browsers: DetectedBrowser[] | undefined;
/** What each finished import brought over, by browser id. */
const imported = new Map<string, string>();
const importing = new Set<string>();
/** Imports that brought nothing over, with why; their row offers to try again. */
const failed = new Map<string, string>();
/** Imports that came over without their cookies, since the keychain said no; their row offers to ask again. */
const refused = new Set<string>();
/** Why the native host, which reads the other browsers, last failed (SettingsView.hostError). */
let hostError: string | undefined;

function textRow(text: string, error = false) {
  const row = document.createElement('div');
  row.className = 'row';
  row.append(Object.assign(document.createElement('div'), { className: `row-text${error ? ' host-error' : ''}`, textContent: text }));
  return row;
}

function renderBrowsers() {
  if (!browsers) return browserList.replaceChildren(textRow(t('Looking for your browsers…')));
  if (!browsers.length && hostError) return browserList.replaceChildren(textRow(tMessage(hostError), true));
  if (!browsers.length) return browserList.replaceChildren(textRow(t('No other browsers with bookmarks or history were found on this computer.')));
  browserList.replaceChildren(
    ...browsers.map((b) => {
      const done = imported.get(b.id);
      const busy = importing.has(b.id);
      const row = document.createElement('div');
      row.className = 'row';
      const text = document.createElement('div');
      text.className = 'row-text';
      const why = failed.get(b.id);
      text.append(
        Object.assign(document.createElement('strong'), { textContent: b.name }),
        Object.assign(document.createElement('small'), { className: why || refused.has(b.id) ? 'host-error' : '', textContent: done ?? why ?? browserDetail(b) }),
      );
      const info = document.createElement('div');
      info.className = 'browser-info';
      info.append(Object.assign(document.createElement('span'), { className: 'browser-badge', textContent: b.name[0] }), text);
      if (done && !refused.has(b.id)) {
        const mark = Object.assign(document.createElement('span'), { className: 'browser-done', textContent: t('Imported') });
        mark.prepend(icon('check'));
        row.append(info, mark);
      } else {
        const button = Object.assign(document.createElement('button'), { className: 'button', disabled: busy, textContent: t(busy ? 'Importing…' : why || refused.has(b.id) ? 'Try Again' : 'Import') });
        button.addEventListener('click', () => runImport(b));
        row.append(info);
        // Safari's files: the button takes you to the switch, then Try Again imports.
        if (needsFullDiskAccess(why)) {
          const open = Object.assign(document.createElement('button'), { className: 'button', type: 'button', textContent: 'Open System Settings' });
          open.addEventListener('click', () => api.openFullDiskAccess());
          row.append(open);
        }
        row.append(button);
      }
      return row;
    }),
  );
}

async function runImport(b: DetectedBrowser) {
  importing.add(b.id);
  renderBrowsers();
  failed.delete(b.id);
  try {
    const retrying = refused.has(b.id);
    const r = await (retrying ? api.importBrowserCookies(b.id) : api.importBrowser(b.id));
    if (!retrying && !r.spaces && !r.bookmarks && !r.history && !r.cookies && r.warnings.length) failed.set(b.id, tMessage(r.warnings[0]));
    else {
      imported.set(b.id, importSummary(r));
      if (r.cookiesRefused) refused.add(b.id);
      else refused.delete(b.id);
    }
  } catch {
    failed.set(b.id, t('Couldn’t import this one'));
  }
  importing.delete(b.id);
  renderBrowsers();
}

function detectBrowsers() {
  browsers = undefined;
  renderBrowsers();
  api.detectBrowsers().then(
    (found) => ((browsers = found), renderBrowsers()),
    () => ((browsers = []), renderBrowsers()),
  );
}
detectBrowsers();

// A bookmarks file exported from any browser, for the ones not found above.
const bookmarksFile = document.getElementById('bookmarksFile') as HTMLInputElement;
const chooseBookmarksFile = document.getElementById('chooseBookmarksFile') as HTMLButtonElement;
const bookmarksFileStatus = document.getElementById('bookmarksFileStatus')!;

chooseBookmarksFile.addEventListener('click', () => bookmarksFile.click());
bookmarksFile.addEventListener('change', async () => {
  const file = bookmarksFile.files?.[0];
  bookmarksFile.value = '';
  if (!file) return;
  chooseBookmarksFile.disabled = true;
  chooseBookmarksFile.textContent = t('Importing…');
  let summary: string;
  let ok = false;
  try {
    const r = await api.importBookmarksFile(await file.text(), file.name);
    ok = r.bookmarks > 0;
    summary = ok ? `${file.name}: ${importSummary(r)}` : r.warnings.length ? tMessage(r.warnings[0]) : t('No bookmarks were found in {file}.', { file: file.name });
  } catch {
    summary = t('Couldn’t import {file}', { file: file.name });
  }
  bookmarksFileStatus.textContent = summary;
  bookmarksFileStatus.classList.toggle('host-error', !ok);
  chooseBookmarksFile.disabled = false;
  chooseBookmarksFile.textContent = t(ok ? 'Choose Another…' : 'Choose File…');
});

// ---- appearance & tabs -------------------------------------------------------------

const archiveAfter = document.getElementById('archiveAfter') as HTMLSelectElement;
const sleepAfter = document.getElementById('sleepAfter') as HTMLSelectElement;
const peekPinnedLinks = document.getElementById('peekPinnedLinks') as HTMLInputElement;
const peekShiftClick = document.getElementById('peekShiftClick') as HTMLInputElement;
const monochromeIcons = document.getElementById('monochromeIcons') as HTMLInputElement;
const glass = document.getElementById('glass') as HTMLInputElement;
const compactFavorites = document.getElementById('compactFavorites') as HTMLInputElement;
const darkPages = document.getElementById('darkPages') as HTMLInputElement;
const sectionTitles = document.getElementById('sectionTitles') as HTMLInputElement;
const spaceNameFirst = document.getElementById('spaceNameFirst') as HTMLInputElement;
const restoreWindows = document.getElementById('restoreWindows') as HTMLInputElement;
const openLinksInFlechinha = document.getElementById('openLinksInFlechinha') as HTMLInputElement;
const favoritesPerSpace = document.getElementById('favoritesPerSpace') as HTMLInputElement;
const autoPictureInPicture = document.getElementById('autoPictureInPicture') as HTMLInputElement;

for (const card of document.querySelectorAll<HTMLElement>('.theme-card')) {
  card.addEventListener('click', async () => render(await api.set({ theme: card.dataset.theme as SettingsView['theme'] })));
}
const languageChoice = document.getElementById('language') as HTMLSelectElement;
languageChoice.addEventListener('change', () => {
  // Every Flecha page loads again in its new language (pageLanguage.ts), this one on this pane rather than the one it was opened at.
  history.replaceState(null, '', location.pathname);
  void api.set({ language: languageChoice.value as SettingsView['language'] });
});
archiveAfter.addEventListener('change', async () => render(await api.set({ archiveAfterHours: Number(archiveAfter.value) })));
sleepAfter.addEventListener('change', async () => render(await api.set({ sleepAfterHours: Number(sleepAfter.value) })));
document.getElementById('clearNeverSleep')!.addEventListener('click', async () => render(await api.set({ neverSleepSites: [] })));
peekPinnedLinks.addEventListener('change', async () => render(await api.set({ peekPinnedLinks: peekPinnedLinks.checked })));
peekShiftClick.addEventListener('change', async () => render(await api.set({ peekShiftClick: peekShiftClick.checked })));
monochromeIcons.addEventListener('change', async () => render(await api.set({ monochromeIcons: monochromeIcons.checked })));
glass.addEventListener('change', async () => render(await api.set({ glass: glass.checked })));
for (const card of document.querySelectorAll<HTMLElement>('.glass-card')) {
  card.addEventListener('click', async () => render(await api.set({ glassStrength: card.dataset.strength as SettingsView['glassStrength'] })));
}
compactFavorites.addEventListener('change', async () => render(await api.set({ compactFavorites: compactFavorites.checked })));
darkPages.addEventListener('change', async () => render(await api.set({ darkPages: darkPages.checked })));
sectionTitles.addEventListener('change', async () => render(await api.set({ sectionTitles: sectionTitles.checked })));
spaceNameFirst.addEventListener('change', async () => render(await api.set({ spaceNameFirst: spaceNameFirst.checked })));
restoreWindows.addEventListener('change', async () => render(await api.set({ restoreWindows: restoreWindows.checked })));
openLinksInFlechinha.addEventListener('change', async () => render(await api.set({ openLinksInFlechinha: openLinksInFlechinha.checked })));
favoritesPerSpace.addEventListener('change', async () => {
  // Turning it off keeps one favorite per address: the others, and their names and icons, go.
  const off = `${t('Bring every Space’s favorites back into one row?')}\n\n${t('A site that is a favorite in several Spaces is kept once, the one in this Space first; the other copies close and go to the archive.')}`;
  if (!favoritesPerSpace.checked && !confirm(off)) return void (favoritesPerSpace.checked = true);
  render(await api.set({ favoritesPerSpace: favoritesPerSpace.checked }));
});
const showLocalServers = document.getElementById('showLocalServers') as HTMLInputElement;
showLocalServers.addEventListener('change', async () => render(await api.set({ showLocalServers: showLocalServers.checked })));
document.getElementById('showIgnoredPorts')!.addEventListener('click', async () => render(await api.set({ ignoredLocalPorts: [] })));
autoPictureInPicture.addEventListener('change', async () => render(await api.set({ autoPictureInPicture: autoPictureInPicture.checked })));

// ---- keyboard shortcuts: click a key cap, press the new keys --------------------------

const shortcutGroups = document.getElementById('shortcut-groups')!;
const shortcutNotice = document.getElementById('shortcut-notice')!;
let shortcuts: SettingsView['shortcuts'] = [];
let recordingId: string | undefined;

/** e.code names the physical key, so ⌥ combinations don't turn into "å" or "∂". */
const CODE_KEYS: Record<string, string> = {
  BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'",
  Backquote: '`', Minus: '-', Equal: '=', ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
  Enter: 'Return', Tab: 'Tab', Space: 'Space', Backspace: 'Backspace', Delete: 'Delete',
};

function acceleratorFor(key: RecordedKey): string | undefined {
  const base = /^Key([A-Z])$/.exec(key.code)?.[1] ?? /^Digit(\d)$/.exec(key.code)?.[1] ?? /^(F\d{1,2})$/.exec(key.code)?.[1] ?? CODE_KEYS[key.code];
  if (!base) return undefined;
  const mods = [key.control && 'Ctrl', key.alt && 'Alt', key.shift && 'Shift', key.meta && 'Cmd'].filter(Boolean);
  // Plain keys belong to the page you're typing in; only function keys work alone.
  if (!mods.length && !/^F\d/.test(base)) return undefined;
  return [...mods, base].join('+');
}

function renderShortcuts() {
  const groups = [...new Set(shortcuts.map((s) => s.group))];
  shortcutGroups.replaceChildren(
    ...groups.map((title) => {
      const group = document.createElement('div');
      group.className = 'shortcut-group';
      const card = document.createElement('div');
      card.className = 'card';
      for (const item of shortcuts.filter((s) => s.group === title)) {
        const row = document.createElement('div');
        row.className = `row shortcut-row${item.changed ? ' changed' : ''}`;
        const label = Object.assign(document.createElement('span'), { className: 'shortcut-label', textContent: item.label });
        const actions = document.createElement('span');
        actions.className = 'shortcut-actions';
        if (item.changed) {
          const reset = Object.assign(document.createElement('button'), { className: 'shortcut-reset', title: t('Back to the default') });
          reset.append(icon('reload'));
          reset.addEventListener('click', async () => applyShortcuts(await api.set({ shortcut: { id: item.id, keys: 'default' } })));
          actions.append(reset);
        }
        if (item.fixed) {
          actions.append(Object.assign(document.createElement('kbd'), { textContent: item.keys }));
        } else {
          const cap = Object.assign(document.createElement('button'), { className: 'keycap' });
          const recording = recordingId === item.id;
          cap.classList.toggle('recording', recording);
          cap.classList.toggle('empty', !item.keys);
          cap.textContent = recording ? t('Press keys…') : item.keys || t('None');
          cap.title = t(recording ? 'Esc cancels · ⌫ removes the shortcut' : 'Click to record a new shortcut');
          cap.addEventListener('click', () => void startRecording(recording ? undefined : item.id));
          actions.append(cap);
        }
        row.append(label, actions);
        card.append(row);
      }
      group.append(Object.assign(document.createElement('h2'), { textContent: title }), card);
      return group;
    }),
  );
}

async function startRecording(id: string | undefined) {
  recordingId = id;
  await api.recordShortcut(!!id);
  renderShortcuts();
}

api.onKey(async (key) => {
  if (!recordingId) return;
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(key.key)) return;
  const id = recordingId;
  if (key.code === 'Escape' && !key.shift && !key.control && !key.alt && !key.meta) return startRecording(undefined);
  const removing = (key.code === 'Backspace' || key.code === 'Delete') && !key.shift && !key.control && !key.alt && !key.meta;
  const keys = removing ? null : acceleratorFor(key);
  if (keys === undefined) return showNotice(t('Use at least one of {keys} with a key, or a function key.', { keys: IS_MAC ? '⌘ ⌃ ⌥' : `Ctrl, Alt, ${IS_WINDOWS ? 'Win' : 'Super'}` }));
  await startRecording(undefined);
  applyShortcuts(await api.set({ shortcut: { id, keys } }));
});

function applyShortcuts(view: SettingsView) {
  shortcuts = view.shortcuts;
  renderShortcuts();
  showNotice(view.notice);
}

let noticeTimer: number | undefined;
function showNotice(text: string | undefined) {
  shortcutNotice.textContent = text ?? '';
  shortcutNotice.hidden = !text;
  clearTimeout(noticeTimer);
  if (text) noticeTimer = window.setTimeout(() => (shortcutNotice.hidden = true), 5000);
}

document.getElementById('resetShortcuts')!.addEventListener('click', async () => applyShortcuts(await api.set({ resetShortcuts: true })));
// Leaving the pane or the window ends recording.
window.addEventListener('blur', () => recordingId && void startRecording(undefined));
for (const item of document.querySelectorAll<HTMLElement>('.nav-item')) item.addEventListener('click', () => recordingId && void startRecording(undefined));

const agentEnabled = document.getElementById('agentEnabled') as HTMLInputElement;
let agent: SettingsView['agent'] = { enabled: false, search: { service: '' } };

/** For the user scope: by default `claude mcp add` only covers the folder it runs in. */
function claudeCommand() {
  return `claude mcp add --scope user --transport http flecha ${agent.endpoint} --header "Authorization: Bearer ${agent.token}"`;
}

function agentJson() {
  return JSON.stringify(
    { mcpServers: { flecha: { type: 'http', url: agent.endpoint, headers: { Authorization: `Bearer ${agent.token}` } } } },
    null,
    2,
  );
}

/** Says what a button just did, in the button, for a moment. */
function flashLabel(button: HTMLButtonElement, text: string) {
  // A second click while it still says so mustn't take that for the button's own label.
  const label = (button.dataset.label ??= button.textContent ?? '');
  button.textContent = text;
  clearTimeout(Number(button.dataset.timer));
  button.dataset.timer = String(setTimeout(() => (button.textContent = label), 1200));
}

async function copied(button: HTMLButtonElement, text: string) {
  await api.copy(text);
  flashLabel(button, t('Copied'));
}

// ---- where agents search -----------------------------------------------------------------

const agentSearch = document.getElementById('agentSearch') as HTMLSelectElement;
const agentSearchForm = document.getElementById('agentSearchForm') as HTMLFormElement;
const agentSearchValue = document.getElementById('agentSearchValue') as HTMLInputElement;
const AGENT_SEARCH_HINTS: Record<string, string> = {
  '': 'In background tabs, one at a time. An engine may ask for a check after many: a service made for programs doesn’t.',
  brave: 'With your own key, from api-dashboard.search.brave.com. What agents search for goes to Brave.',
  searxng: 'Your own server, or one that lets you: it has to allow the "json" format.',
};

function showAgentSearch(service: string, notice?: string) {
  const { search } = agent;
  agentSearch.value = service;
  agentSearchForm.hidden = !service;
  document.getElementById('agentSearchHint')!.textContent = notice ?? (service && service === search?.service ? `In use. ${AGENT_SEARCH_HINTS[service]}` : AGENT_SEARCH_HINTS[service]);
  // The key never comes back to the page.
  agentSearchValue.type = service === 'brave' ? 'password' : 'text';
  agentSearchValue.placeholder = service !== 'brave' ? 'https://search.example.com' : search?.service === 'brave' ? 'Saved. Paste another key to change it' : 'API key';
  agentSearchValue.setAttribute('aria-label', service === 'brave' ? 'Brave Search API key' : 'Address of the SearXNG server');
  agentSearchValue.value = service === 'searxng' ? (search?.url ?? '') : '';
}

agentSearch.addEventListener('change', async () => {
  showAgentSearch(agentSearch.value);
  if (agentSearch.value) agentSearchValue.focus();
  else render(await api.set({ agentSearch: { service: '' } }));
});
agentSearchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const service = agentSearch.value;
  const view = await api.set({ agentSearch: { service, value: agentSearchValue.value } });
  if (view.notice) return showAgentSearch(service, view.notice);
  agentSearchValue.blur();
  agent = view.agent;
  showAgentSearch(agent.search.service);
});

agentEnabled.addEventListener('change', async () => render(await api.set({ agentEnabled: agentEnabled.checked })));
document.getElementById('copyClaudeCommand')!.addEventListener('click', (e) => copied(e.currentTarget as HTMLButtonElement, claudeCommand()));
document.getElementById('copyAgentJson')!.addEventListener('click', (e) => copied(e.currentTarget as HTMLButtonElement, agentJson()));
document.getElementById('newAgentToken')!.addEventListener('click', async (e) => {
  const button = e.currentTarget as HTMLButtonElement;
  render(await api.newAgentToken());
  flashLabel(button, t('Changed'));
  // The token itself is never shown, and what was copied before has stopped working.
  // `claude mcp add` refuses a name it already has, so the old entry has to go first.
  document.getElementById('agentTokenHint')!.textContent =
    t('The old token no longer works. Copy the command or config again; in Claude Code, run “claude mcp remove flecha” first.');
});

// The sidebar wears the active Space's colour, like the browser window's.
const systemDark = matchMedia('(prefers-color-scheme: dark)');
let worn: SettingsView | undefined;
/** Settings' own window when it is the small one (a popup), whose title bar the browser can colour. */
const ownPopup = chrome.windows.getCurrent().then((w) => (w.type === 'popup' ? w.id : undefined));
function applyTint() {
  if (!worn?.tint) return;
  const shown = shownTint(worn, systemDark.matches);
  document.documentElement.style.setProperty('--tint', shown);
  wearGlass(worn, shown);
  // The previews of each strength are glass of their own, in the same colour.
  document.getElementById('glassStrengthRow')!.hidden = !worn.glass || reducedTransparency.matches;
  for (const card of document.querySelectorAll<HTMLElement>('.glass-card')) {
    wearGlass({ glass: true, glassStrength: card.dataset.strength as SettingsView['glassStrength'] }, shown, card.querySelector<HTMLElement>('.glass-preview')!);
  }
  // The title bar joins in (patch 0057), so the window is one colour from the top, like the browser's.
  if (typeof chrome.flechaPrivate?.setTitlebarColor === 'function') {
    void ownPopup
      .then(async (id) => {
        if (id !== undefined) await chrome.flechaPrivate.setTitlebarColor(shown, id);
      })
      .catch(() => undefined);
  }
}
for (const query of [systemDark, reducedTransparency]) query.addEventListener('change', applyTint);

function render(view: SettingsView) {
  worn = view;
  applyTint();
  adBlock.checked = view.adBlock;
  warnUnsafeSites.checked = view.unsafeSites.on;
  document.getElementById('unsafeSitesStatus')!.textContent = unsafeSitesStatus(view.unsafeSites);
  if (searchEngine.options.length !== view.searchEngines.length) {
    searchEngine.replaceChildren(...view.searchEngines.map((e) => new Option(e.name, e.id)));
  }
  searchEngine.value = view.searchEngine;
  downloadsFolder.textContent = view.downloadsFolder;
  downloadsFolder.title = view.downloadsFolder;
  askWhereToSave.checked = view.askWhereToSave;
  fastDownloadsCard.hidden = view.fastDownloads === undefined;
  fastDownloads.checked = !!view.fastDownloads;
  void showConnections();
  for (const card of document.querySelectorAll<HTMLElement>('.theme-card')) {
    card.classList.toggle('selected', card.dataset.theme === view.theme);
    card.setAttribute('aria-checked', String(card.dataset.theme === view.theme));
  }
  languageChoice.value = view.language;
  archiveAfter.value = String(view.archiveAfterHours);
  sleepAfter.value = String(view.sleepAfterHours);
  document.getElementById('neverSleepRow')!.hidden = !view.neverSleepSites.length;
  document.getElementById('neverSleepSites')!.textContent = view.neverSleepSites.join(', ');
  peekPinnedLinks.checked = view.peekPinnedLinks;
  peekShiftClick.checked = view.peekShiftClick;
  monochromeIcons.checked = view.monochromeIcons;
  compactFavorites.checked = view.compactFavorites;
  glass.checked = view.glass;
  for (const card of document.querySelectorAll<HTMLElement>('.glass-card')) {
    card.classList.toggle('selected', card.dataset.strength === view.glassStrength);
    card.setAttribute('aria-checked', String(card.dataset.strength === view.glassStrength));
  }
  darkPages.checked = view.darkPages;
  sectionTitles.checked = view.sectionTitles;
  spaceNameFirst.checked = view.spaceNameFirst;
  restoreWindows.checked = view.restoreWindows;
  if (!recordingId) {
    shortcuts = view.shortcuts;
    renderShortcuts();
  }
  openLinksInFlechinha.checked = view.openLinksInFlechinha;
  favoritesPerSpace.checked = view.favoritesPerSpace;
  blockThirdPartyCookies.checked = view.blockThirdPartyCookies;
  for (const box of privacySwitches) box.checked = !!view.privacy[box.dataset.privacy as keyof SettingsView['privacy']];
  cleanLinks.checked = view.cleanLinks;
  refuseCookieBanners.checked = view.refuseCookieBanners;
  pageSearch.checked = view.pageSearch;
  void refreshPageSearch();
  linkRules = view.linkRules;
  ruleSpaces = view.spaces;
  renderLinkRules();
  showLocalServers.checked = view.showLocalServers;
  document.getElementById('ignoredPortsRow')!.hidden = !view.ignoredLocalPorts.length;
  document.getElementById('ignoredPorts')!.textContent = view.ignoredLocalPorts.map((p) => `:${p}`).join(', ');
  autoPictureInPicture.checked = view.autoPictureInPicture;
  renderBackup(view.spacesBackup);
  agent = view.agent;
  agentEnabled.checked = agent.enabled;
  if (!agentSearchForm.contains(document.activeElement)) showAgentSearch(agent.search.service);
  for (const row of document.querySelectorAll<HTMLElement>('[data-agent-only]')) row.hidden = !agent.enabled;
  // Without the native host the bridge never starts; say why rather than "Starting…".
  const endpoint = document.getElementById('agentEndpoint')!;
  endpoint.textContent = agent.endpoint ?? (agent.enabled && view.hostError ? tMessage(view.hostError) : t('Starting…'));
  endpoint.classList.toggle('host-error', !agent.endpoint && !!view.hostError);
  for (const id of ['copyClaudeCommand', 'copyAgentJson']) (document.getElementById(id) as HTMLButtonElement).disabled = !agent.endpoint;
  // Look for browsers again once the host works (Flecha was reopened, say).
  const hostWorksNow = !!hostError && !view.hostError;
  hostError = view.hostError;
  if (hostWorksNow && browsers && !browsers.length) detectBrowsers();
  else renderBrowsers();
  // Not while it's being typed in: a change elsewhere re-renders the page.
  openDrmInSafari.checked = view.openDrmInSafari;
  if (document.activeElement !== drmHosts) drmHosts.value = view.drmHosts;
  if (document.activeElement !== consoleBadgeHiddenHosts) consoleBadgeHiddenHosts.value = view.consoleBadgeHiddenHosts;
  if (!environments.length) {
    environments = view.environments;
    renderEnvironments();
  }

  const { isDefault, canSet } = view.defaultBrowser;
  makeDefault.hidden = isDefault;
  makeDefault.disabled = !canSet;
  defaultStatus.textContent = isDefault
    ? t('Flecha is your default browser.')
    : canSet
      ? t('Links from other apps open in your current default browser.')
      : t('Not available in this build of Flecha.');
}

makeDefault.addEventListener('click', async () => render(await api.makeDefaultBrowser()));
// macOS asks for confirmation in its own dialog, so check again when the window regains focus.
window.addEventListener('focus', async () => render(await api.get()));
// The agent bridge's address and the native host's errors come later than the change that asked for them.
api.onChange(async () => render(await api.get()));

document.getElementById('openBoosts')!.addEventListener('click', () => api.openBoosts());
document.getElementById('showTour')!.addEventListener('click', () => api.showTour());
document.getElementById('chooseFolder')!.addEventListener('click', async () => render(await api.chooseDownloadsFolder()));
askWhereToSave.addEventListener('change', async () => render(await api.set({ askWhereToSave: askWhereToSave.checked })));

// ---- Downloads: several connections at once -------------------------------------------------

const fastDownloadsCard = document.getElementById('fastDownloadsCard')!;
const fastDownloads = document.getElementById('fastDownloads') as HTMLInputElement;
const fastDownloadsStatus = document.getElementById('fastDownloadsStatus')!;
const fastDownloadsNote = document.getElementById('fastDownloadsNote')!;
fastDownloads.addEventListener('change', async () => render(await api.set({ fastDownloads: fastDownloads.checked })));

type Connections = Awaited<ReturnType<SettingsApi['connections']>>;

function connectionRow(connection: Connections['connections'][number], on: boolean) {
  const row = document.createElement('label');
  row.className = 'row connection';
  const text = document.createElement('div');
  text.className = 'row-text';
  const name = document.createElement('strong');
  name.textContent = connection.name;
  const detail = document.createElement('small');
  detail.textContent = connection.metered
    ? connection.active
      ? 'Connected. Can use mobile data, which may cost money.'
      : 'Not connected. Can use mobile data, which may cost money.'
    : connection.active
      ? 'Connected'
      : 'Not connected';
  text.append(name, detail);
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'switch';
  check.checked = on;
  check.addEventListener('change', async () => render(await api.set({ downloadConnection: { key: connection.key, on: check.checked } })));
  row.append(text, check);
  return row;
}

function connectionsStatus({ connections, on, inTheWay, folderClosed }: Connections) {
  if (inTheWay === 'vpn') return 'A VPN is on, so downloads go through it as usual, and through nothing else.';
  if (inTheWay) return 'A proxy is set, so downloads go through it as usual, and through nothing else.';
  if (folderClosed) return 'macOS keeps Flecha’s helper out of your Downloads folder, so downloads go as usual. To allow it, switch on flecha-node in System Settings › Privacy & Security › Files & Folders.';
  const ready = connections.filter((c) => c.active && on.includes(c.key)).map((c) => c.name);
  if (ready.length < 2) return 'For now downloads go as usual: this takes two connections, both connected and switched on.';
  return `Ready: ${ready.join(' + ')}`;
}

let connectionsShown = '';
/** The rows below the switch. Drawn again only when something changed, or a switch would lose its focus. */
async function showConnections() {
  // Asking takes the native host, so only when someone looks.
  if (fastDownloads.checked && !fastDownloadsCard.offsetParent) return;
  let rows: HTMLElement[] = [];
  let status = '';
  let key = 'off';
  if (fastDownloads.checked) {
    try {
      const found = await api.connections();
      // Switched off meanwhile.
      if (!fastDownloads.checked) return;
      key = JSON.stringify(found);
      // What is plugged in comes first.
      rows = [...found.connections].sort((a, b) => Number(b.active) - Number(a.active)).map((c) => connectionRow(c, found.on.includes(c.key)));
      status = connectionsStatus(found);
    } catch {
      key = 'failed';
      status = 'The connections couldn’t be read, so downloads go as usual.';
    }
  }
  if (key === connectionsShown) return;
  connectionsShown = key;
  for (const row of fastDownloadsCard.querySelectorAll('.connection')) row.remove();
  fastDownloadsCard.append(...rows);
  fastDownloadsStatus.textContent = status;
  fastDownloadsStatus.hidden = !status;
  fastDownloadsNote.hidden = !rows.length;
}
// Something may be plugged in while the pane is there to see it.
setInterval(() => fastDownloads.checked && document.visibilityState === 'visible' && void showConnections(), 3000);
document.querySelector('.nav-item[data-pane="downloads"]')!.addEventListener('click', () => void showConnections());

searchEngine.addEventListener('change', async () =>
  render(await api.set({ searchEngine: searchEngine.value as SettingsView['searchEngine'] })),
);
function unsafeSitesStatus({ on, updated, count, problem }: SettingsView['unsafeSites']) {
  if (!on) return '';
  if (!updated) return t(problem ? 'The lists couldn’t be downloaded yet: Flecha tries again every hour.' : 'Downloading the lists…');
  const when = new Date(updated).toLocaleString(locale(), { weekday: 'long', hour: '2-digit', minute: '2-digit' });
  return t('{n} sites and pages, updated {when}.', { n: count.toLocaleString(locale()), when });
}
warnUnsafeSites.addEventListener('change', async () => render(await api.set({ warnUnsafeSites: warnUnsafeSites.checked })));
adBlock.addEventListener('change', async () => render(await api.set({ adBlock: adBlock.checked })));

// ---- Privacy: third-party cookies and clearing browsing data -------------------------------

const blockThirdPartyCookies = document.getElementById('blockThirdPartyCookies') as HTMLInputElement;
blockThirdPartyCookies.addEventListener('change', async () => render(await api.set({ blockThirdPartyCookies: blockThirdPartyCookies.checked })));
const cleanLinks = document.getElementById('cleanLinks') as HTMLInputElement;
cleanLinks.addEventListener('change', async () => render(await api.set({ cleanLinks: cleanLinks.checked })));
const refuseCookieBanners = document.getElementById('refuseCookieBanners') as HTMLInputElement;
refuseCookieBanners.addEventListener('change', async () => render(await api.set({ refuseCookieBanners: refuseCookieBanners.checked })));

const privacySwitches = [...document.querySelectorAll<HTMLInputElement>('[data-privacy]')];
for (const box of privacySwitches) box.addEventListener('change', async () => render(await api.set({ privacy: { [box.dataset.privacy!]: box.checked } })));

const clearChecks = ['clearHistory', 'clearCookies', 'clearCache'].map((id) => document.getElementById(id) as HTMLInputElement);
const clearButton = document.getElementById('clearData') as HTMLButtonElement;
const clearStatus = document.getElementById('clearStatus')!;
const syncClearButton = () => (clearButton.disabled = !clearChecks.some((c) => c.checked));
for (const check of clearChecks) check.addEventListener('change', syncClearButton);
clearButton.addEventListener('click', async () => {
  const range = document.getElementById('clearRange') as HTMLSelectElement;
  const [history, cookies, cache] = clearChecks.map((c) => c.checked);
  const what = [history && t('history'), cookies && t('cookies and site data'), cache && t('cached files')].filter(Boolean).join(', ');
  if (!(await confirmed(t('Clear {what}?', { what }), t('From {range}, in every Space. This can’t be undone.', { range: range.selectedOptions[0].textContent!.toLowerCase() }), 'Clear'))) return;
  clearButton.disabled = true;
  clearStatus.textContent = t('Clearing…');
  try {
    await api.clearBrowsingData({ sinceHours: Number(range.value), history, cookies, cache });
    clearStatus.textContent = t('Cleared.');
  } catch {
    clearStatus.textContent = t('Couldn’t clear everything. Try again.');
  }
  syncClearButton();
  void refreshPageSearch();
});

// ---- Privacy: the pages kept to find them by meaning ---------------------------------------

const pageSearch = document.getElementById('pageSearch') as HTMLInputElement;
let pagesKept = 0;
let pageSearchTimer = 0;
let pageSearchAsked = 0;

function pageSearchNote(status: PageSearchStatus) {
  if (!status.ollama) return 'Ollama isn’t running. Open it (or install it from ollama.com) to find pages by meaning.';
  if (!status.model) return 'Ollama has no model for this yet. In Terminal, run: ollama pull embeddinggemma';
  const left = status.waiting ? `, ${status.waiting} still to read` : '';
  const weak = status.multilingual ? '' : ' It finds pages in English and few in other languages. For those, run in Terminal: ollama pull embeddinggemma (622 MB); or use “Search my history for…” at the bottom of the command bar.';
  return `Read by ${status.model}${left}.${weak}`;
}

/** How many pages are kept and what reads them; again every few seconds while something is missing. */
async function refreshPageSearch(known?: PageSearchStatus) {
  const mine = ++pageSearchAsked;
  const status = known ?? (await api.pageSearch());
  // An answer from before the pages were erased, say.
  if (mine !== pageSearchAsked) return;
  pagesKept = status.pages;
  document.getElementById('pageSearchKept')!.hidden = !pageSearch.checked && !status.pages;
  document.getElementById('pageSearchCount')!.textContent = status.pages === 1 ? '1 page kept' : `${status.pages.toLocaleString('en')} pages kept`;
  document.getElementById('pageSearchNote')!.textContent = pageSearch.checked ? pageSearchNote(status) : 'Not used while this is off.';
  (document.getElementById('pageSearchErase') as HTMLButtonElement).disabled = !status.pages;
  clearTimeout(pageSearchTimer);
  const settled = status.model && !status.waiting;
  if (pageSearch.checked && !settled && document.visibilityState === 'visible') pageSearchTimer = window.setTimeout(() => void refreshPageSearch(), 5000);
}
window.addEventListener('focus', () => void refreshPageSearch());

pageSearch.addEventListener('change', async () => {
  render(await api.set({ pageSearch: pageSearch.checked }));
  if (pageSearch.checked || !pagesKept) return;
  const detail = 'They are no longer used. If you keep them, they will be there when you turn this on again.';
  if ((await askDialog({ message: 'Erase the pages kept so far?', detail, buttons: ['Erase', 'Keep'], defaultId: 0, cancelId: 1 })) === 0) await refreshPageSearch(await api.erasePageSearch());
});
document.getElementById('pageSearchErase')!.addEventListener('click', async () => {
  const detail = 'What Flecha kept to find pages by their meaning goes. Your history stays. This can’t be undone.';
  if (await confirmed('Erase the pages kept?', detail, 'Erase')) await refreshPageSearch(await api.erasePageSearch());
});

// ---- Passwords: Chromium's password manager and autofill, and Apple Passwords --------------

const autofillSwitches = [...document.querySelectorAll<HTMLInputElement>('input[data-autofill]')];
const iCloudButton = document.getElementById('installICloudPasswords') as HTMLButtonElement;
const iCloudStatus = document.getElementById('iCloudPasswordsStatus')!;
const iCloudAbout = iCloudStatus.textContent;

function renderPasswords(view: PasswordsView) {
  for (const input of autofillSwitches) {
    const key = input.dataset.autofill as AutofillSetting;
    input.checked = !!view[key];
    input.disabled = view.locked.includes(key);
  }
  iCloudButton.hidden = view.iCloudPasswords;
  iCloudStatus.textContent = view.iCloudPasswords ? 'Installed. Click its key in the toolbar once to link it to iCloud with the code it shows.' : iCloudAbout;
}

// macOS starts Apple's helper only for browsers Apple has approved, and stops it for any other (passwords.ts):
// there, its own AutoFill menu fills these passwords instead of the extension.
document.getElementById('iCloudPasswords')!.hidden = IS_MAC;
for (const id of ['applePasswords', 'appleExport']) document.getElementById(id)!.hidden = !IS_MAC;
for (const button of document.querySelectorAll('.open-apple-passwords')) button.addEventListener('click', () => api.openApplePasswords());

const refreshPasswords = () => api.passwords().then(renderPasswords, () => undefined);
for (const input of autofillSwitches) {
  input.addEventListener('change', async () => renderPasswords(await api.setAutofill(input.dataset.autofill as AutofillSetting, input.checked)));
}
document.getElementById('openPasswords')!.addEventListener('click', () => api.openPasswords('passwords'));
// The file is every password in plain text: from Import on, the pane says to delete it until you say it's gone.
const FILE_REMINDER = 'passwordsFile';
const showFileReminder = () => (document.getElementById('passwordsFileReminder')!.hidden = !localStorage.getItem(FILE_REMINDER));
document.getElementById('importPasswords')!.addEventListener('click', () => {
  localStorage.setItem(FILE_REMINDER, '1');
  showFileReminder();
  void api.openPasswords('import');
});
document.getElementById('passwordsFileDeleted')!.addEventListener('click', () => {
  localStorage.removeItem(FILE_REMINDER);
  showFileReminder();
});
showFileReminder();
const copyExportPage = document.getElementById('copyExportPage')!;
copyExportPage.addEventListener('click', async () => {
  await navigator.clipboard.writeText('chrome://password-manager/settings');
  copyExportPage.textContent = 'Copied';
  setTimeout(() => (copyExportPage.textContent = 'Copy Address'), 1500);
});
document.getElementById('getPasswordManager')!.addEventListener('click', () => api.getPasswordManager());
iCloudButton.addEventListener('click', () => api.installICloudPasswords());
// Installing happens in the Web Store tab: look again when Settings is back in front.
window.addEventListener('focus', refreshPasswords);
void refreshPasswords();

// ---- Air Traffic Control ---------------------------------------------------------------

let linkRules: LinkRule[] = [];
let ruleSpaces: SettingsView['spaces'] = [];
const spaceName = (id: string) => {
  const space = ruleSpaces.find((s) => s.id === id);
  return space ? `${space.emoji ? `${space.emoji} ` : ''}${space.name}` : '';
};

function renderLinkRules() {
  const select = document.getElementById('linkRuleSpace') as HTMLSelectElement;
  const chosen = select.value;
  select.replaceChildren(...ruleSpaces.map((s) => new Option(spaceName(s.id), s.id)));
  if (ruleSpaces.some((s) => s.id === chosen)) select.value = chosen;
  document.getElementById('linkRules')!.replaceChildren(
    ...linkRules.map((rule) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      const match = Object.assign(document.createElement('span'), { className: 'grow mono', textContent: rule.match });
      const arrow = Object.assign(document.createElement('small'), { textContent: `→ ${spaceName(rule.spaceId)}` });
      const remove = Object.assign(document.createElement('button'), { className: 'icon-only', type: 'button', title: t('Remove rule') });
      remove.append(icon('close'));
      remove.onclick = async () => render(await api.set({ linkRules: linkRules.filter((r) => r.id !== rule.id) }));
      row.append(match, arrow, remove);
      return row;
    }),
  );
}

document.getElementById('linkRuleForm')!.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('linkRuleMatch') as HTMLInputElement;
  const spaceId = (document.getElementById('linkRuleSpace') as HTMLSelectElement).value;
  const match = input.value.trim();
  if (!match || !spaceId) return input.focus();
  render(await api.set({ linkRules: [...linkRules, { id: crypto.randomUUID(), match, spaceId }] }));
  input.value = '';
});

// ---- Tabs & Spaces: export and import ------------------------------------------------------

document.getElementById('tm-export')!.addEventListener('click', () => api.exportSpaces());
const importFile = document.getElementById('tm-import-file') as HTMLInputElement;
document.getElementById('tm-import')!.addEventListener('click', () => importFile.click());
importFile.addEventListener('change', async () => {
  const file = importFile.files?.[0];
  importFile.value = '';
  if (!file) return;
  if (!(await confirmed(t('Replace your Spaces with those in “{file}”?', { file: file.name }), 'Your Spaces, pinned tabs and favorites become those in the file. Export first to keep a copy of what you have now.', 'Replace'))) return;
  await api.importSpaces(await file.text());
});

// ---- Tabs & Spaces: the daily backup --------------------------------------------------------

const spacesBackup = document.getElementById('spacesBackup') as HTMLInputElement;
const backupFolder = document.getElementById('backupFolder')!;
const chooseBackupFolder = document.getElementById('chooseBackupFolder') as HTMLButtonElement;
const backupStatus = document.getElementById('backupStatus')!;
const backUpNow = document.getElementById('backUpNow') as HTMLButtonElement;
const backupPrivacy = document.getElementById('backupPrivacy')!;

function renderBackup(backup: SettingsView['spacesBackup']) {
  spacesBackup.checked = backup.enabled;
  backupFolder.textContent = backup.folder ?? (backup.canChooseFolder ? 'No folder yet. Pick one in iCloud Drive to have the backups on your other Macs too.' : 'A folder in your Documents.');
  chooseBackupFolder.hidden = !backup.canChooseFolder;
  const last = backup.lastAt && `${dayLabel(backup.lastAt)} at ${new Date(backup.lastAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  const failed = backup.error && `${backup.error.message}${backup.enabled ? ' Flecha tries again every hour.' : ''}${last ? ` Last backup: ${last}.` : ''}`;
  backupStatus.textContent = backup.running ? 'Backing up…' : failed || last || 'None yet.';
  backupStatus.classList.toggle('host-error', !backup.running && !!failed);
  backUpNow.disabled = backup.running || !backup.folder;
  backupPrivacy.hidden = !backup.error?.privacy;
}

/** Both may open the folder picker: one at a time. */
async function pickingFolder(change: Promise<SettingsView>) {
  spacesBackup.disabled = chooseBackupFolder.disabled = true;
  try {
    render(await change);
  } finally {
    spacesBackup.disabled = chooseBackupFolder.disabled = false;
  }
}
spacesBackup.addEventListener('change', () => pickingFolder(api.set({ spacesBackupEnabled: spacesBackup.checked })));
chooseBackupFolder.addEventListener('click', () => pickingFolder(api.chooseBackupFolder()));
backUpNow.addEventListener('click', async () => render(await api.backUpNow()));
document.getElementById('openPrivacySettings')!.addEventListener('click', () => api.openPrivacySettings());

// ---- Archive ---------------------------------------------------------------------------

let archive: ArchivedTab[] = [];
const archiveSearch = document.getElementById('archiveSearch') as HTMLInputElement;

function archiveIcon(url: string) {
  const img = document.createElement('img');
  img.className = 'favicon';
  img.alt = '';
  // The browser's own icon cache (the favicon permission), where there is one.
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    img.src = chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=32`);
  }
  return img;
}

const dayLabel = (time: number) => {
  const day = new Date(time).toDateString();
  if (day === new Date().toDateString()) return t('Today');
  if (day === new Date(Date.now() - 86_400_000).toDateString()) return t('Yesterday');
  return new Date(time).toLocaleDateString(locale(), { weekday: 'long', month: 'short', day: 'numeric' });
};

function renderArchive() {
  const matches = finder(archiveSearch.value);
  const items = archive.filter((a) => matches(a.title, a.url));
  const list = document.getElementById('archiveList')!;
  (document.getElementById('clearArchive') as HTMLButtonElement).disabled = !archive.length;
  if (!items.length) {
    list.replaceChildren(Object.assign(document.createElement('div'), { className: 'empty', textContent: t(archive.length ? 'Nothing matches.' : 'The archive is empty.') }));
    return;
  }
  const rows: HTMLElement[] = [];
  let day = '';
  for (const item of items.slice(0, 500)) {
    const label = dayLabel(item.closedAt);
    if (label !== day) rows.push(Object.assign(document.createElement('div'), { className: 'day', textContent: (day = label) }));
    const edit = async (op: 'reopen' | 'remove') => {
      archive = await api.editArchive({ op, closedAt: item.closedAt, url: item.url });
      renderArchive();
    };
    const time = new Date(item.closedAt).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
    rows.push(pageRow(item, time, () => edit('reopen'), t('Remove from the archive'), () => edit('remove')));
  }
  list.replaceChildren(...rows);
}

/** A page in the archive or the snoozed list: a click opens it, its × does without it. */
function pageRow(item: { url: string; title: string }, time: string, open: () => void, removeLabel: string, removed: () => void) {
  const row = document.createElement('div');
  row.className = 'list-row';
  row.title = readableUrl(item.url);
  let site = item.url;
  try {
    site = readableHost(new URL(item.url).hostname.replace(/^www\./, ''));
  } catch {
    // Not a web address; show it whole.
  }
  const title = Object.assign(document.createElement('span'), { className: 'grow', textContent: item.title || item.url });
  const sub = Object.assign(document.createElement('small'), { textContent: `${site} · ${time}` });
  const remove = Object.assign(document.createElement('button'), { className: 'icon-only', type: 'button', title: removeLabel });
  remove.append(icon('close'));
  remove.onclick = (e) => {
    e.stopPropagation();
    removed();
  };
  row.onclick = open;
  row.append(archiveIcon(item.url), title, sub, remove);
  return row;
}

function renderSnoozed(snoozed: SnoozedTab[]) {
  document.getElementById('snoozed')!.hidden = !snoozed.length;
  document.getElementById('snoozedList')!.replaceChildren(
    ...snoozed.map((item) => {
      const edit = async (op: 'open' | 'cancel') => renderSnoozed(await api.editSnoozed({ op, id: item.id }));
      return pageRow({ url: item.url, title: item.customTitle || item.title }, momentLabel(item.wakeAt), () => edit('open'), 'Cancel: it goes to the archive', () => edit('cancel'));
    }),
  );
}

archiveSearch.addEventListener('input', renderArchive);
document.getElementById('clearArchive')!.addEventListener('click', async () => {
  if (!(await confirmed(tn('Forget the archived tab?', 'Forget all {n} archived tabs?', archive.length), 'They won’t come up in the command bar any more. This can’t be undone.', 'Clear Archive'))) return;
  archive = await api.editArchive({ op: 'clear' });
  renderArchive();
});
api.onArchive((items) => {
  archive = items;
  renderArchive();
});
api.archive().then((items) => {
  archive = items;
  renderArchive();
});
api.onSnoozed(renderSnoozed);
api.snoozed().then(renderSnoozed);

api.get().then(render);
