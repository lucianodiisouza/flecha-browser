/**
 * The daily backup of the Spaces, as files: the shell makes the JSON and says when
 * (chromium/shell/lib/spacesBackup.ts), the host writes it, since an extension can only
 * write to Downloads.
 *
 * Each computer's backups carry its name, so two Macs may share a folder in iCloud Drive
 * without replacing or deleting each other's.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** How many backups of this computer stay in the folder. */
const KEEP = 30;
/** A folder in the cloud or on a network disk may never answer. */
const TIMEOUT = 60_000;

/** Where backups go when no folder can be picked (anywhere but macOS). It is made on the first backup. */
export const defaultBackupFolder = () => path.join(os.homedir(), 'Documents', 'Flecha Backups');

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

/** Writes today's backup into `folder`, over an earlier one from today, and deletes the oldest past KEEP. */
export async function writeBackup(folder: string, json: string, computer?: string, now = new Date()): Promise<void> {
  if (!path.isAbsolute(folder)) throw new Error('The backup folder must be a full path.');
  JSON.parse(json);
  const prefix = namePrefix(computer ?? (await computerName()));
  const name = `${prefix}${dateStamp(now)}.json`;
  // Written beside the backup, then renamed: a backup cut short never replaces a good one.
  const partial = path.join(folder, `.${name}.partial`);
  const write = async () => {
    try {
      if (folder === defaultBackupFolder()) await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(partial, json);
      await fs.rename(partial, path.join(folder, name));
    } catch (err) {
      await fs.rm(partial, { force: true }).catch(() => undefined);
      throw new Error(whyNot(err as NodeJS.ErrnoException));
    }
    // The backup is made: an old one that won't go is no reason to say it failed.
    await prune(folder, prefix).catch((err) => console.error('[flecha-host] old backups stay', err));
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The backup folder didn’t answer. Check its disk or iCloud Drive.')), TIMEOUT);
  });
  await Promise.race([write(), late]).finally(() => clearTimeout(timer));
}

/** Only files named exactly as this computer's backups are: the folder may hold anything else. */
async function prune(folder: string, prefix: string) {
  const backups = (await fs.readdir(folder, { withFileTypes: true }))
    .filter((entry) => {
      // Some disks give accents back decomposed.
      const name = entry.name.normalize('NFC');
      return entry.isFile() && name.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}\.json$/.test(name.slice(prefix.length));
    })
    .map((entry) => entry.name)
    // By date, the end of the name.
    .sort((a, b) => (a.slice(-15) < b.slice(-15) ? -1 : 1));
  for (const name of backups.slice(0, -KEEP)) await fs.rm(path.join(folder, name));
}

function whyNot(err: NodeJS.ErrnoException): string {
  switch (err.code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return 'The backup folder can’t be found. Connect its disk or choose another folder.';
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return `Flecha isn’t allowed to write in the backup folder. Choose another one${process.platform === 'darwin' ? ', or allow it in System Settings › Privacy & Security › Files and Folders' : ''}.`;
    case 'ENOSPC':
    case 'EDQUOT':
      return 'There is no room left on the backup folder’s disk.';
    default:
      return err.message;
  }
}

/** macOS's own folder picker. Resolves to nothing when it is cancelled. */
export function chooseBackupFolder(): Promise<string | undefined> {
  if (process.platform !== 'darwin') return Promise.reject(new Error('Choosing a folder only works on macOS.'));
  return new Promise((resolve, reject) => {
    // `activate` brings the picker in front of Flecha's windows.
    const script = ['activate', 'POSIX path of (choose folder with prompt "Choose where Flecha saves its daily backups")'];
    execFile('osascript', script.flatMap((line) => ['-e', line]), (err, stdout, stderr) => {
      // -128 is Cancel, whatever the language of the message.
      if (err) return stderr.includes('(-128)') ? resolve(undefined) : reject(new Error(stderr.trim() || err.message));
      // Without the slash AppleScript ends folders with.
      resolve(path.resolve(stdout.replace(/\n$/, '')));
    });
  });
}
