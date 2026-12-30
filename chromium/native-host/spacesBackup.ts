/**
 * The daily backup of the Spaces, as files: the shell makes the JSON and says when
 * (chromium/shell/lib/spacesBackup.ts), the host writes it, since an extension can only
 * write to Downloads.
 *
 * Each computer's backups carry its name, so two Macs may share a folder in iCloud Drive
 * without replacing or deleting each other's.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BackupFailure } from '../shared/types';

/** How many backups of this computer stay in the folder. */
const KEEP = 30;
/** A folder on a network disk may never answer, nor may the user when macOS asks them about it. */
const TIMEOUT = 60_000;
/** A folder picker nobody answers counts as cancelled. */
const PICKER_TIMEOUT = 10 * 60_000;
/** The argument that has the host's file write a backup instead (main.ts). */
export const WRITER = '--write-backup';
const IS_MAC = process.platform === 'darwin';

/** Where backups go when no folder can be picked (anywhere but macOS). It is made on the first backup. */
export function defaultBackupFolder(platform: string = process.platform, home = os.homedir(), env = process.env): string {
  const { join, isAbsolute } = platform === 'win32' ? path.win32 : path.posix;
  let documents = join(home, 'Documents');
  if (platform === 'linux') {
    // Linux desktops name it in the user's language and say how in this file.
    try {
      const dirs = readFileSync(join(env.XDG_CONFIG_HOME || join(home, '.config'), 'user-dirs.dirs'), 'utf8');
      const named = /^\s*XDG_DOCUMENTS_DIR="(.+)"/m.exec(dirs)?.[1].replace(/\\(.)/g, '$1').replace(/^\$HOME(?=\/|$)/, () => home);
      if (named && isAbsolute(named)) documents = named;
    } catch {
      // No such file: Documents it is.
    }
  }
  return join(documents, 'Flecha Backups');
}

/** The computer's name as its owner knows it; a Mac's host name changes with the network it is on. */
async function computerName(): Promise<string> {
  const name = await new Promise<string>((resolve) => {
    if (process.platform !== 'darwin') return resolve('');
    execFile('scutil', ['--get', 'ComputerName'], (err, stdout) => resolve(err ? '' : stdout.trim()));
  });
  return name || os.hostname();
}

/** "Flecha Backup <computer> ", which a date and ".json" follow. */
function namePrefix(computer: string) {
  const safe = computer.normalize('NFC').replace(/[\u0000-\u001f/\\:*?"<>|]/g, '-').trim().slice(0, 60).trim();
  return `Flecha Backup ${safe || 'computer'} `;
}

/** Local time: a backup is of the day its owner made it. */
const dateStamp = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/**
 * Writes today's backup from a process of its own. macOS holds whoever opens a file in a
 * protected folder until the user has answered its question, a dead disk holds them for good,
 * and nothing gets that thread back: the host must not be the one that waits.
 * Resolves to what went wrong, or to nothing.
 */
export function saveBackup(folder: string, json: string, writer = [process.argv[1], WRITER], timeout = TIMEOUT): Promise<BackupFailure | undefined> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, writer, { windowsHide: true }, (err, stdout, stderr) => {
      clearTimeout(timer);
      if (err || stderr) console.error('[flecha-host] backup:', err?.message ?? stderr);
      resolve(err ? { message: 'The backup stopped before it was written.' } : stdout ? (JSON.parse(stdout) as BackupFailure) : undefined);
    });
    // Not left to execFile, which waits for the process to be gone: one stuck on a disk may never go.
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(
        IS_MAC
          ? { message: 'The backup folder didn’t answer. macOS may be asking whether Flecha can use it; if not, check its disk.', privacy: true }
          : { message: 'The backup folder didn’t answer. Check its disk.' },
      );
    }, timeout);
    // A writer that is already gone is reported above.
    child.stdin!.on('error', () => undefined);
    child.stdin!.end(JSON.stringify([folder, json]));
  });
}

/** The process saveBackup starts: a folder and the JSON come in, what went wrong goes out. */
export async function runWriter() {
  // Should Flecha quit meanwhile, nobody else would end this. Not exit(), which waits for the stuck thread.
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2 * TIMEOUT).unref();
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
  const [folder, json] = JSON.parse(input) as [string, string];
  await writeBackup(folder, json).catch((err) => process.stdout.write(JSON.stringify(whyNot(err))));
}

/** Writes today's backup into `folder`, over an earlier one from today, and deletes the oldest past KEEP. */
export async function writeBackup(folder: string, json: string, computer?: string, now = new Date()): Promise<void> {
  if (!path.isAbsolute(folder)) throw new Error('The backup folder must be a full path.');
  JSON.parse(json);
  const prefix = namePrefix(computer ?? (await computerName()));
  const name = `${prefix}${dateStamp(now)}.json`;
  // Written beside the backup, then renamed: a backup cut short never replaces a good one.
  const partial = path.join(folder, `.${name}.partial`);
  try {
    if (folder === defaultBackupFolder()) await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(partial, json);
    await fs.rename(partial, path.join(folder, name));
  } catch (err) {
    await fs.rm(partial, { force: true }).catch(() => undefined);
    throw err;
  }
  // The backup is made: an old one that won't go is no reason to say it failed.
  await prune(folder, prefix).catch((err) => console.error('old backups stay', err));
}

/** Only files named exactly as this computer's backups are: the folder may hold anything else. */
async function prune(folder: string, prefix: string) {
  const files = (await fs.readdir(folder, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name);
  // Some disks give accents back decomposed.
  const named = (start: string, end: RegExp) => files.filter((name) => name.normalize('NFC').startsWith(start) && end.test(name.normalize('NFC').slice(start.length)));
  const backups = named(prefix, /^\d{4}-\d{2}-\d{2}\.json$/)
    // By date, the end of the name.
    .sort((a, b) => (a.slice(-15) < b.slice(-15) ? -1 : 1));
  // And what a backup cut short left behind.
  const partials = named(`.${prefix}`, /^\d{4}-\d{2}-\d{2}\.json\.partial$/);
  for (const name of [...backups.slice(0, -KEEP), ...partials]) await fs.rm(path.join(folder, name));
}

/** In words for Settings. Only macOS has another folder to offer. */
export function whyNot(err: NodeJS.ErrnoException): BackupFailure {
  switch (err.code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return { message: `The backup folder can’t be found. Connect its disk${IS_MAC ? ' or choose another folder' : ''}.` };
    case 'EPERM':
      // How macOS's privacy rules refuse; a folder's own permissions say EACCES.
      if (IS_MAC) return { message: 'macOS doesn’t let Flecha write in the backup folder.', privacy: true };
    // falls through
    case 'EACCES':
    case 'EROFS':
      return { message: `Flecha isn’t allowed to write in the backup folder.${IS_MAC ? ' Choose another one.' : ''}` };
    case 'ENOSPC':
    case 'EDQUOT':
      return { message: 'There is no room left on the backup folder’s disk.' };
    default:
      return { message: err.message };
  }
}

/** System Settings where the user lets apps into Documents, iCloud Drive and other disks. */
export function openPrivacySettings(): Promise<void> {
  if (!IS_MAC) return Promise.reject(new Error('Only macOS has these settings.'));
  return new Promise((resolve, reject) => {
    execFile('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'], (err) => (err ? reject(err) : resolve()));
  });
}

/** `activate` brings the picker in front of Flecha's windows. */
export const PICKER_SCRIPT = ['activate', 'POSIX path of (choose folder with prompt "Choose where Flecha saves its daily backups")'];

/** macOS's own folder picker. Resolves to nothing when it is cancelled. */
export function chooseBackupFolder(script = PICKER_SCRIPT, timeout = PICKER_TIMEOUT): Promise<string | undefined> {
  if (!IS_MAC) return Promise.reject(new Error('Choosing a folder only works on macOS.'));
  return new Promise((resolve, reject) => {
    execFile('osascript', script.flatMap((line) => ['-e', line]), { timeout }, (err, stdout, stderr) => {
      // -128 is Cancel, whatever the language of the message.
      if (err) return err.killed || stderr.includes('(-128)') ? resolve(undefined) : reject(new Error(stderr.trim() || err.message));
      // Without the slash AppleScript ends folders with.
      resolve(path.resolve(stdout.replace(/\n$/, '')));
    });
  });
}
