/** The Spaces as a file, and their daily backup (Settings › Tabs & Spaces). Run with `npm test`. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { PICKER_SCRIPT, WRITER, chooseBackupFolder, defaultBackupFolder, saveBackup, whyNot, writeBackup } from '../../native-host/spacesBackup.ts';
import { Store } from '../../shared/store.ts';
import { SpacesBackup, backupDue, folderLabel, parseSpaces, spacesJson, type BackupHost } from '../lib/spacesBackup.ts';

const at = (day: number, hour = 12) => new Date(2026, 2, day, hour).getTime();

function setup() {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const view = store.attachView(store.createView({ resume: true }));
  const mail = store.addTab(view, 'https://mail.test/');
  store.toggleFavorite(view, mail.id);
  const docs = store.addTab(view, 'https://docs.test/é');
  store.togglePin(view, docs.id);
  store.addTab(view, 'https://today.test/');
  store.newSpace();
  return { store, mail };
}

// ---- the file ---------------------------------------------------------------

test('the file has the Spaces and settings, not the agent token, the backup settings or what only this session knows', () => {
  const { store, mail } = setup();
  store.setAgent({ enabled: true, token: 'secret-token' });
  store.setSpacesBackup({ enabled: true, folder: '/Users/me/Backups', lastAt: at(9), error: { message: 'secret-error' } });
  store.setSearchEngine('kagi');
  store.updateTab(mail.id, { loading: true, history: { entries: [{ url: 'https://before.test/', title: 'Before' }], index: 0 } });
  const json = spacesJson(store.state);
  const file = JSON.parse(json);
  assert.deepEqual(file.spaces, JSON.parse(JSON.stringify(store.state.spaces)));
  assert.deepEqual(file.favorites, [mail.id]);
  assert.equal(file.searchEngine, 'kagi');
  assert.equal(file.tabs[mail.id].url, 'https://mail.test/');
  for (const key of ['agent', 'spacesBackup', 'window']) assert.ok(!(key in file), key);
  for (const key of ['loading', 'audible', 'history']) assert.ok(!(key in file.tabs[mail.id]), key);
  for (const secret of ['secret-token', 'secret-error', '/Users/me/Backups', 'before.test']) assert.ok(!json.includes(secret), secret);
  // The Store itself is left as it was.
  assert.equal(store.state.agent?.token, 'secret-token');
});

test('a backup imports back unchanged, and the computer keeps its own agent, backup and window settings', () => {
  const { store } = setup();
  store.setSpacesBackup({ enabled: true, folder: '/Users/me/Backups' });
  const json = spacesJson(store.state);

  const other = new Store({ load: () => undefined, save: () => undefined });
  const mine = {
    agent: { enabled: true, token: 'my-token' },
    spacesBackup: { enabled: true, folder: '/Users/other/Elsewhere', lastAt: at(3) },
    window: { x: 1, y: 2, width: 800, height: 600 },
  };
  Object.assign(other.state, structuredClone(mine));
  const kept = ({ agent, spacesBackup, window }: Store['state']) => ({ agent, spacesBackup, window });
  assert.ok(other.replaceState(parseSpaces(json, other.state)!));
  assert.equal(spacesJson(other.state), json);
  assert.deepEqual(kept(other.state), mine);

  // Not even a file that has some (a state file from elsewhere) sets them.
  const theirs = JSON.stringify({ ...JSON.parse(json), agent: { enabled: true, token: 'their-token' }, spacesBackup: { enabled: true, folder: '/theirs' }, window: {} });
  assert.deepEqual(kept(parseSpaces(theirs, other.state)!), mine);
  const fresh = new Store({ load: () => undefined, save: () => undefined });
  assert.ok(fresh.replaceState(parseSpaces(theirs, fresh.state)!));
  assert.deepEqual(kept(fresh.state), { agent: undefined, spacesBackup: undefined, window: undefined });
});

test('the torrent app’s login never leaves in a file, nor comes from one', () => {
  const store = new Store({ load: () => undefined, save: () => undefined });
  const mine = { app: 'qbittorrent', password: 'my-password' } as unknown as Store['state']['torrents'];
  store.setTorrents(mine);
  const json = spacesJson(store.state);
  assert.ok(!json.includes('my-password'));
  const theirs = JSON.stringify({ ...JSON.parse(json), torrents: { app: 'qbittorrent', url: 'https://theirs.example' } });
  assert.ok(store.replaceState(parseSpaces(theirs, store.state)!));
  assert.deepEqual(store.state.torrents, mine);
});

test('a file that isn’t a backup changes nothing', () => {
  const { store } = setup();
  const before = spacesJson(store.state);
  for (const bad of ['', '{"spaces": [']) assert.equal(parseSpaces(bad, store.state), undefined);
  for (const bad of ['null', '[]', '"text"', '{"spaces": []}']) assert.equal(store.replaceState(parseSpaces(bad, store.state)!), false);
  assert.equal(spacesJson(store.state), before);
});

// ---- when -------------------------------------------------------------------

test('a backup is due once a day, by the calendar, and until it works', () => {
  const on = { enabled: true, folder: '/b' };
  assert.equal(backupDue(undefined, at(9)), false);
  assert.equal(backupDue({ ...on, enabled: false }, at(9)), false);
  assert.equal(backupDue({ enabled: true }, at(9)), false);
  assert.equal(backupDue(on, at(9)), true);
  assert.equal(backupDue({ ...on, lastAt: at(9, 0) }, at(9, 23)), false);
  assert.equal(backupDue({ ...on, lastAt: at(9, 23) }, at(10, 0)), true);
  // The clock was set back.
  assert.equal(backupDue({ ...on, lastAt: at(10) }, at(9)), true);
  assert.equal(backupDue({ ...on, lastAt: at(9, 8), error: { message: 'No room' } }, at(9)), true);
});

function backups(host: Partial<BackupHost> = {}, canChoose = true) {
  const { store } = setup();
  const writes: string[] = [];
  const clock = { now: at(9) };
  const backup = new SpacesBackup(
    store,
    { write: async (folder) => (writes.push(folder), undefined), chooseFolder: async () => '/picked', defaultFolder: async () => '/default', ...host },
    canChoose,
    () => {},
    () => clock.now,
  );
  const settled = () => new Promise((r) => setTimeout(r, 0));
  return { store, writes, clock, backup, settled };
}

test('turning it on asks for a folder and backs up at once, then the next day', async () => {
  const { store, writes, clock, backup, settled } = backups();
  await backup.runIfDue();
  assert.deepEqual(writes, []);
  await backup.setEnabled(true);
  await settled();
  assert.deepEqual(writes, ['/picked']);
  assert.deepEqual(store.state.spacesBackup, { enabled: true, folder: '/picked', lastAt: at(9), error: undefined });
  await backup.runIfDue();
  assert.equal(writes.length, 1);
  clock.now = at(10, 7);
  // At start and the alarm at once.
  await Promise.all([backup.runIfDue(), backup.runIfDue()]);
  assert.equal(writes.length, 2);
});

test('a cancelled picker changes nothing and is no error', async () => {
  const { store, backup, writes } = backups({ chooseFolder: async () => undefined });
  await backup.setEnabled(true);
  assert.equal(store.state.spacesBackup, undefined);
  store.setSpacesBackup({ enabled: true, folder: '/before', lastAt: at(9) });
  await backup.chooseFolder();
  assert.deepEqual(store.state.spacesBackup, { enabled: true, folder: '/before', lastAt: at(9) });
  assert.deepEqual(writes, []);
});

test('without a folder picker, backups go to the default folder, wherever it is each time they are turned on', async () => {
  let folder = '/default';
  const { store, writes, backup, settled } = backups({ defaultFolder: async () => folder }, false);
  await backup.setEnabled(true);
  assert.equal(store.state.spacesBackup?.folder, '/default');
  await settled();
  folder = '/moved';
  await backup.setEnabled(false);
  assert.equal(store.state.spacesBackup?.folder, '/default');
  await backup.setEnabled(true);
  await settled();
  assert.deepEqual(writes, ['/default', '/moved']);
});

test('one folder picker at a time, whoever asks', async () => {
  let asked = 0;
  let answer = (_folder?: string) => {};
  const { store, backup, settled } = backups({ chooseFolder: () => (asked++, new Promise((resolve) => (answer = resolve))) });
  const both = Promise.all([backup.setEnabled(true), backup.chooseFolder()]);
  answer('/picked');
  await both;
  await settled();
  assert.equal(asked, 1);
  assert.equal(store.state.spacesBackup?.folder, '/picked');
  void backup.chooseFolder();
  assert.equal(asked, 2);
});

test('a new folder gets a backup of its own', async () => {
  const { store, writes, backup, settled } = backups();
  store.setSpacesBackup({ enabled: true, folder: '/before', lastAt: at(9) });
  await backup.chooseFolder();
  await settled();
  assert.deepEqual(writes, ['/picked']);
  assert.equal(store.state.spacesBackup?.lastAt, at(9));
});

test('a failure is kept for Settings, and the next hour tries again', async () => {
  let broken = true;
  const { store, clock, backup } = backups({ write: async () => (broken ? { message: 'Refused', privacy: true } : undefined) });
  store.setSpacesBackup({ enabled: true, folder: '/b', lastAt: at(8) });
  await backup.runIfDue();
  assert.deepEqual(store.state.spacesBackup, { enabled: true, folder: '/b', lastAt: at(8), error: { message: 'Refused', privacy: true } });
  broken = false;
  clock.now = at(9, 13);
  await backup.runIfDue();
  assert.deepEqual(store.state.spacesBackup, { enabled: true, folder: '/b', lastAt: at(9, 13), error: undefined });
});

test('a host that can’t be reached is a failure like any other', async () => {
  const { store, backup } = backups({ write: async () => Promise.reject(new Error('No helper')) });
  store.setSpacesBackup({ enabled: true, folder: '/b' });
  await backup.run();
  assert.deepEqual(store.state.spacesBackup?.error, { message: 'No helper' });
});

// ---- the native host's part --------------------------------------------------

function tempFolder(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-backup-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}
const day = (n: number) => new Date(2026, 0, n, 12);

test('one file a day: the same day writes over it, and nothing else is left behind', async (t) => {
  const folder = tempFolder(t);
  await writeBackup(folder, '{"n":1}', 'Léa’s Mac', day(5));
  await writeBackup(folder, '{"n":2}', 'Léa’s Mac', day(5));
  assert.deepEqual(fs.readdirSync(folder).map((f) => f.normalize('NFC')), ['Flecha Backup Léa’s Mac 2026-01-05.json']);
  assert.equal(fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8'), '{"n":2}');
});

test('the last 30 stay; files with any other name do too, another computer’s backups included', async (t) => {
  const folder = tempFolder(t);
  const foreign = [
    'Flecha Spaces 2020-01-01.json',
    'Flecha Backup Other 2020-01-01.json',
    'Flecha Backup Mac Pro 2020-01-01.json',
    'Flecha Backup Mac 2020-01-01 copy.json',
    'Flecha Backup Mac 2020-01-01.json.zip',
    'My Flecha Backup Mac 2020-01-01.json',
    'notes.txt',
  ];
  for (const name of foreign) fs.writeFileSync(path.join(folder, name), 'mine');
  // Named as a backup, but a folder.
  fs.mkdirSync(path.join(folder, 'Flecha Backup Mac 2019-01-01.json'));
  for (let n = 1; n <= 33; n++) await writeBackup(folder, '{}', 'Mac', day(n));
  const files = fs.readdirSync(folder);
  for (const name of [...foreign, 'Flecha Backup Mac 2019-01-01.json']) assert.ok(files.includes(name), name);
  const kept = files.filter((f) => /^Flecha Backup Mac 2026-\d\d-\d\d\.json$/.test(f)).sort();
  assert.equal(kept.length, 30);
  assert.equal(kept[0], 'Flecha Backup Mac 2026-01-04.json');
  assert.equal(kept.at(-1), 'Flecha Backup Mac 2026-02-02.json');
  assert.equal(files.length, 30 + foreign.length + 1);
});

test('a computer’s name can’t lead out of the folder', async (t) => {
  const folder = tempFolder(t);
  await writeBackup(folder, '{}', '../a/b:c', day(5));
  assert.deepEqual(fs.readdirSync(folder), ['Flecha Backup ..-a-b-c 2026-01-05.json']);
});

test('what can’t be written says why, and leaves the last backup alone', async (t) => {
  const folder = tempFolder(t);
  await writeBackup(folder, '{"n":1}', 'Mac', day(5));
  await assert.rejects(writeBackup(folder, '{"n":', 'Mac', day(5)));
  await assert.rejects(writeBackup('backups', '{}', 'Mac', day(5)), /full path/);
  await assert.rejects(writeBackup(path.join(folder, 'gone'), '{}', 'Mac', day(5)), { code: 'ENOENT' });
  assert.ok(!fs.existsSync(path.join(folder, 'gone')));
  assert.equal(fs.readFileSync(path.join(folder, 'Flecha Backup Mac 2026-01-05.json'), 'utf8'), '{"n":1}');
});

test('what a backup cut short left behind goes with the next one', async (t) => {
  const folder = tempFolder(t);
  for (const name of ['.Flecha Backup Mac 2026-01-04.json.partial', '.Flecha Backup Other 2026-01-04.json.partial']) fs.writeFileSync(path.join(folder, name), '{"n":');
  await writeBackup(folder, '{}', 'Mac', day(5));
  assert.deepEqual(fs.readdirSync(folder).sort(), ['.Flecha Backup Other 2026-01-04.json.partial', 'Flecha Backup Mac 2026-01-05.json']);
});

// ---- the process that writes: what it is told, and what it never answers ----------------

const isMac = process.platform === 'darwin';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-test-'));
// Not after(): while the build below is awaited, Node can take the file's tests for done and run it.
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const outfile = path.join(dir, 'flecha-host.cjs');
// The host's own file, as build.mjs makes it.
await build({ entryPoints: [fileURLToPath(new URL('../../native-host/main.ts', import.meta.url))], bundle: true, platform: 'node', format: 'cjs', target: 'node22', loader: { '.wasm': 'binary' }, outfile });
const writer = [outfile, WRITER];

test('the host’s own file writes the backup, in a process of its own', async (t) => {
  const folder = path.join(tempFolder(t), 'Été à deux, l’autre');
  fs.mkdirSync(folder);
  const json = JSON.stringify({ pad: 'é'.repeat(300_000) });
  assert.equal(await saveBackup(folder, json, writer), undefined);
  const files = fs.readdirSync(folder);
  assert.equal(files.length, 1);
  assert.match(files[0], /^Flecha Backup .+ \d{4}-\d\d-\d\d\.json$/);
  assert.equal(fs.readFileSync(path.join(folder, files[0]), 'utf8'), json);
  assert.match((await saveBackup(path.join(folder, 'gone'), '{}', writer))!.message, /can’t be found/);
  assert.match((await saveBackup('backups', '{}', writer))!.message, /full path/);
});

test('a folder that never answers is given up on, and so is a writer that dies', async () => {
  const started = Date.now();
  const failure = await saveBackup('/b', '{}', ['-e', 'setInterval(() => {}, 1000)'], 300);
  assert.match(failure!.message, /didn’t answer/);
  assert.equal(!!failure!.privacy, isMac);
  assert.ok(Date.now() - started < 5000);
  assert.match((await saveBackup('/b', '{}', ['-e', 'process.exit(3)']))!.message, /stopped before/);
});

test('a folder that can’t be written to says so', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const folder = tempFolder(t);
  fs.chmodSync(folder, 0o500);
  const failure = await saveBackup(folder, '{}', writer);
  assert.match(failure!.message, /isn’t allowed to write/);
  assert.ok(!failure!.privacy);
});

test('macOS refusing leads to System Settings', { skip: !isMac }, async (t) => {
  const folder = tempFolder(t);
  // A locked folder is refused with the same error as one its privacy rules protect.
  execFileSync('chflags', ['uchg', folder]);
  try {
    assert.deepEqual(await saveBackup(folder, '{}', writer), { message: 'macOS doesn’t let Flecha write in the backup folder.', privacy: true });
  } finally {
    execFileSync('chflags', ['nouchg', folder]);
  }
});

test('only macOS is said to have System Settings or another folder to offer', () => {
  for (const code of ['ENOENT', 'EPERM', 'EACCES', 'EROFS', 'ENOSPC']) {
    const { message, privacy } = whyNot(Object.assign(new Error(code), { code }));
    assert.notEqual(message, code);
    assert.equal(!!privacy, isMac && code === 'EPERM');
    if (!isMac) assert.doesNotMatch(message, /macOS|another/);
  }
});

// ---- the folder ----------------------------------------------------------------

test('the default folder is in Documents on Windows, whatever the name in the path', () => {
  assert.equal(defaultBackupFolder('win32', 'C:\\Users\\Léa O\'Neil', {}), 'C:\\Users\\Léa O\'Neil\\Documents\\Flecha Backups');
  assert.equal(defaultBackupFolder('win32', 'D:\\', {}), 'D:\\Documents\\Flecha Backups');
});

test('on Linux it is in the desktop’s documents folder, named in the user’s language', { skip: process.platform === 'win32' }, (t) => {
  const home = tempFolder(t);
  const folder = (env = {}) => defaultBackupFolder('linux', home, env);
  assert.equal(folder(), `${home}/Documents/Flecha Backups`);
  const says = (line: string, config = '.config') => {
    fs.mkdirSync(path.join(home, config), { recursive: true });
    fs.writeFileSync(path.join(home, config, 'user-dirs.dirs'), `# XDG_DOCUMENTS_DIR="$HOME/no"\nXDG_MUSIC_DIR="$HOME/Musik"\n${line}\n`);
  };
  says('XDG_DOCUMENTS_DIR="$HOME/Dokumente $& \\"alt\\""');
  assert.equal(folder(), `${home}/Dokumente $& "alt"/Flecha Backups`);
  says('XDG_DOCUMENTS_DIR="/data/papiers"');
  assert.equal(folder(), '/data/papiers/Flecha Backups');
  // Not a full path, or not there.
  for (const line of ['XDG_DOCUMENTS_DIR="papiers"', 'XDG_DOCUMENTS_DIR=""', '']) {
    says(line);
    assert.equal(folder(), `${home}/Documents/Flecha Backups`, line);
  }
  says('XDG_DOCUMENTS_DIR="$HOME/Ailleurs"', 'conf');
  assert.equal(folder({ XDG_CONFIG_HOME: `${home}/conf` }), `${home}/Ailleurs/Flecha Backups`);
});

test('the default folder of this computer is made on the first backup', async (t) => {
  const home = tempFolder(t);
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  delete process.env.XDG_CONFIG_HOME;
  t.after(() => {
    for (const [name, value] of Object.entries(before)) value === undefined ? delete process.env[name] : (process.env[name] = value);
  });
  const folder = defaultBackupFolder();
  assert.equal(folder, path.join(home, 'Documents', 'Flecha Backups'));
  assert.equal(await saveBackup(folder, '{}', writer), undefined);
  assert.equal(fs.readdirSync(folder).length, 1);
});

// The picker itself takes someone to answer it: these run its script's other half.
test('a picked folder comes back as it is named', { skip: !isMac }, async (t) => {
  const parent = tempFolder(t);
  for (const name of ['Sauvegardes de l\'été', 'Dit "Léa" \\ 100 % $HOME `ls`', ' deux  espaces ', '日本 – 🌵', 'e\u0301te\u0301', 'a:b', 'deux\nlignes']) {
    const folder = path.join(parent, name);
    fs.mkdirSync(folder);
    const quoted = folder.replace(/[\\"]/g, '\\$&');
    const picked = await chooseBackupFolder([`POSIX path of ((POSIX file "${quoted}") as alias)`]);
    assert.equal(picked?.normalize('NFC'), fs.realpathSync(folder).normalize('NFC'));
    assert.equal(await saveBackup(picked!, '{}', writer), undefined);
    assert.equal(fs.readdirSync(folder).length, 1, name);
  }
});

test('the picker’s script is sound; cancelled or never answered, it is no error', { skip: !isMac }, async (t) => {
  execFileSync('osacompile', ['-o', path.join(tempFolder(t), 'picker.scpt'), ...PICKER_SCRIPT.flatMap((line) => ['-e', line])]);
  assert.equal(await chooseBackupFolder(['error number -128']), undefined);
  assert.equal(await chooseBackupFolder(['delay 20'], 200), undefined);
  await assert.rejects(chooseBackupFolder(['error "Not allowed." number -1713']), /Not allowed/);
});

// ---- Settings ----------------------------------------------------------------

test('Settings shows the folder without the way to it', () => {
  assert.equal(folderLabel('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Flecha'), 'iCloud Drive/Flecha');
  assert.equal(folderLabel('/Users/me/Library/Mobile Documents/com~apple~CloudDocs'), 'iCloud Drive');
  assert.equal(folderLabel('/Users/me/Documents/Backups'), '~/Documents/Backups');
  assert.equal(folderLabel('/home/me/Backups'), '~/Backups');
  assert.equal(folderLabel('/Volumes/Disk/Backups'), '/Volumes/Disk/Backups');
});
