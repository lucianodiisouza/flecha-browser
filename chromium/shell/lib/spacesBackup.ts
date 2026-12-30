/**
 * The Spaces as a file: exported by hand, or backed up every day (Settings › Tabs & Spaces)
 * into a folder of the user's, which only the native host can write to (chromium/native-host/spacesBackup.ts).
 */
import type { BackupFailure, BrowserState } from '../../shared/types';
import type { Store } from '../../shared/store';

/** What the backup needs of the native host (nativeHost.ts). */
export interface BackupHost {
  /** Resolves to what went wrong, if anything did. */
  write(folder: string, json: string): Promise<BackupFailure | undefined>;
  /** The system's folder picker; nothing when it is cancelled. */
  chooseFolder(): Promise<string | undefined>;
  defaultFolder(): Promise<string>;
}

/** The local day of a time, as "2026-03-09". */
export function dayOf(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * What is this computer's own, so it stays out of files and no file changes it. The agent token
 * is a password to this browser: a file that could set it would let in whoever made the file.
 * The torrent app comes with its login, the debrid service with its key and what it fetches.
 */
const own = ({ agent, spacesBackup, torrents, debrid, window }: Partial<BrowserState>) => ({ agent, spacesBackup, torrents, debrid, window });

/** Every Space, pinned tab and favorite; Today, the archive and the settings come along. */
export function spacesJson(state: BrowserState): string {
  const tabs = Object.fromEntries(Object.entries(state.tabs).map(([id, { loading, audible, history, ...t }]) => [id, t]));
  return JSON.stringify({ ...state, ...own({}), tabs }, null, 2);
}

/** The state in such a file, with what is `current`'s own. Nothing if it isn't JSON; Store.replaceState checks the rest. */
export function parseSpaces(json: string, current: BrowserState): BrowserState | undefined {
  try {
    return { ...(JSON.parse(json) as BrowserState), ...own(current) };
  } catch {
    return undefined;
  }
}

/** Once a day; a backup that failed is due until it works. */
export function backupDue(backup: BrowserState['spacesBackup'], now: number): boolean {
  if (!backup?.enabled || !backup.folder) return false;
  return !!backup.error || !backup.lastAt || dayOf(backup.lastAt) !== dayOf(now);
}

/** A folder as Settings shows it, without the way to your home or to iCloud Drive. */
export const folderLabel = (folder: string) =>
  folder.replace(/^\/Users\/[^/]+\/Library\/Mobile Documents\/com~apple~CloudDocs(?=\/|$)/, 'iCloud Drive').replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~');

const failure = (err: unknown): BackupFailure => ({ message: (err instanceof Error ? err.message : String(err)) || 'The backup failed.' });

export class SpacesBackup {
  private running: Promise<void> | undefined;
  private picking: Promise<boolean> | undefined;

  constructor(
    private store: Store,
    private host: BackupHost,
    /** Whether the system has a folder picker; elsewhere backups go to the default folder. */
    private canChooseFolder: boolean,
    /** A backup started or ended. */
    private changed: () => void,
    private now: () => number = Date.now,
  ) {}

  get isRunning() {
    return !!this.running;
  }

  /** At start, and every hour. */
  async runIfDue() {
    await this.running;
    if (backupDue(this.store.state.spacesBackup, this.now())) await this.run();
  }

  /** Backs up now. Never rejects: what went wrong is kept for Settings. */
  run(): Promise<void> {
    if (!this.running) {
      this.running = this.write().finally(() => {
        this.running = undefined;
        this.changed();
      });
      this.changed();
    }
    return this.running;
  }

  private async write() {
    const folder = this.store.state.spacesBackup?.folder;
    if (!folder) return;
    const at = this.now();
    const error = await this.host.write(folder, spacesJson(this.store.state)).catch(failure);
    // Another folder may have been picked meanwhile: this says nothing about it.
    if (this.store.state.spacesBackup?.folder !== folder) return;
    this.store.setSpacesBackup(error ? { error } : { lastAt: at, error: undefined });
  }

  /** Turning it on asks for a folder if there is none yet, and makes the first backup. Cancelled, it stays off. */
  async setEnabled(enabled: boolean) {
    // The default folder is looked up again each time: it may have moved, and there is no other way to change it.
    const hasFolder = this.canChooseFolder && !!this.store.state.spacesBackup?.folder;
    if (enabled && !hasFolder && !(await this.pickFolder())) return;
    this.store.setSpacesBackup(enabled ? { enabled } : { enabled, error: undefined });
    void this.runIfDue();
  }

  async chooseFolder() {
    if (await this.pickFolder()) void this.runIfDue();
  }

  /** One picker at a time, even if Settings was reloaded while it is open. */
  private pickFolder(): Promise<boolean> {
    return (this.picking ??= this.askFolder().finally(() => (this.picking = undefined)));
  }

  private async askFolder(): Promise<boolean> {
    try {
      const folder = await (this.canChooseFolder ? this.host.chooseFolder() : this.host.defaultFolder());
      if (!folder) return false;
      // The last backup is in the folder of before.
      if (folder !== this.store.state.spacesBackup?.folder) this.store.setSpacesBackup({ folder, lastAt: undefined, error: undefined });
      return true;
    } catch (err) {
      this.store.setSpacesBackup({ error: failure(err) });
      return false;
    }
  }
}
