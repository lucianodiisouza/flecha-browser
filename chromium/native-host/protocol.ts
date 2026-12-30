/**
 * What the shell extension (chromium/shell/nativeHost.ts) and the native messaging host
 * (host.ts) say to each other. Chromium frames each message as JSON with a length prefix;
 * the host's messages may be at most 1 MB, so bigger ones go as `chunk`s.
 */

/** The host's name in its manifest and in chrome.runtime.connectNative. */
export const HOST_NAME = 'dev.oprimo.flecha.host';

/** Things only Node can do, which the shell asks for and the host answers with a `reply`. */
export interface HostMethods {
  detectBrowsers(): import('../shared/types').DetectedBrowser[];
  readBrowser(id: string, cookiesOnly?: boolean): import('../shared/importApply').BrowserImportData;
  /** A bookmarks file exported from any browser as HTML, by its text; `fileName` is for warnings. */
  readBookmarksHtml(html: string, fileName?: string): import('../shared/importApply').BrowserImportData;
  /** The Electron spike's saved state (its flecha-state.json), if it has one. */
  readFlechaState(): string | undefined;
  /** Opens a web page in Safari: for sites Flecha can't play (Widevine DRM). macOS only. */
  openInSafari(url: string): void;
  /** The computer's connections, for downloads through several at once. macOS only, as the rest of these. */
  readNetwork(): import('../shared/fastDownloads').NetworkState;
  /** Whether macOS lets the host into the Downloads folder. The first time macOS asks the person, and this waits for the answer. */
  mayUseDownloads(): boolean;
  /** Begins one; how it goes comes as `fastDownload` messages. */
  startFastDownload(job: import('../shared/fastDownloads').FastDownloadJob): void;
  /** Chromium's own download of the file is paused, so the host's may have its name once it is there. */
  adoptFastDownload(id: string): void;
  /** Ends it and deletes what there is of it. */
  stopFastDownload(id: string): void;
  /** Connections were switched on or off in Settings. */
  chooseConnections(choices: import('../shared/fastDownloads').ConnectionChoices): void;
  /** Opens a downloaded file, or shows it in the Finder. */
  openFile(path: string, reveal?: boolean): void;
  /** Opens System Settings › Privacy & Security › Full Disk Access, which Safari's import needs. macOS only. */
  openFullDiskAccess(): void;
  /** Opens the Passwords app, where your Apple passwords are. macOS 15 and later. */
  openApplePasswords(): void;
  /** Whether a `tor`, a `wireproxy`, this computer's Tailscale and one Flecha could run are there, by path. */
  findConnectionTools(): { tor?: string; wireproxy?: string; tailscale?: string; tailscaled?: string };
  /** How this computer's Tailscale is, and what is in its network. */
  readTailscale(): import('../shared/tailnet').TailscaleStatus;
  /** Starts Flecha's own Tailscale to sign in: the page to do it on, or nothing if it is signed in already. */
  signInTailscale(): string | undefined;
  /** Signs Flecha's own Tailscale out and forgets it. */
  signOutTailscale(): void;
  /** Keeps a proxy's password or a WireGuard file in the keychain; nothing to forget it. */
  setProxySecret(id: string, secret?: string): void;
  /** Opens a private window that goes through the relay, in a Flecha of its own (privateWindow.ts). */
  openWindow(options: import('../shared/connection').WindowOptions): void;
  /** Writes today's backup of the Spaces into a folder (an absolute path) and deletes this computer's oldest ones. Says what went wrong, if anything did. */
  writeBackup(folder: string, json: string): import('../shared/types').BackupFailure | undefined;
  /** The system's folder picker; nothing when it is cancelled. macOS only. */
  chooseBackupFolder(): string | undefined;
  /** Where backups go when no folder can be picked. */
  defaultBackupFolder(): string;
  /** System Settings at Files & Folders, where macOS keeps who may use Documents and iCloud Drive. macOS only. */
  openPrivacySettings(): void;
  /** Quits this Flecha and opens it again. Answers only when that failed: 'held' if a page or a download kept it open. macOS only. */
  restartFlecha(): 'held';
  /** A downloaded .torrent file, in base64. */
  readTorrentFile(file: string): string;
  /** Hands a magnet link or a .torrent file to the app macOS opens them with. */
  openTorrent(magnetOrFile: string): void;
  /** Whether a torrent app is running, to say why nothing answers at its address. */
  isAppOpen(app: string): boolean;
  /**
   * A website saved in Downloads (siteCopy.ts). The shell fetches, the host writes: big files come
   * in base64 pieces, each one answered before the next, so neither side holds a whole video.
   */
  copyStart(options: import('../shared/siteCopy').CopyStart): { id: string; path: string };
  copyPage(id: string, input: import('../shared/siteCopy').CopyPageInput): { key: string; refs: import('../shared/siteCopy').CopyRef[]; links: import('../shared/siteCopy').CopyLink[]; outside: string[] };
  /** An address that led to a page saved already. */
  copyAlias(id: string, address: string, page: string): void;
  copyFileStart(id: string, file: import('../shared/siteCopy').CopyFileStart): number | undefined;
  copyFileChunk(id: string, file: number, base64: string): void;
  copyFileEnd(id: string, file: number, ok: boolean): import('../shared/siteCopy').CopyFileResult;
  copyJoin(id: string, url: string, tracks: string[][]): void;
  copyWritePage(id: string, key: string, last: boolean, leftOut: Array<{ url: string; why: import('../shared/siteCopy').LeftOut }>): import('../shared/siteCopy').CopyTotals;
  copyFinish(id: string, end: import('../shared/siteCopy').CopyEnd): import('../shared/siteCopy').CopyTotals & { path: string };
  copyShow(path: string, open: boolean): void;
  /** What automatic subtitles have to work with on this computer: whisper.cpp, FFmpeg, models. */
  subtitlesStatus(prefs: import('../shared/subtitles').SubtitlePrefs): import('../shared/subtitles').SubtitlesStatus;
  /** Deletes a model Flecha downloaded. */
  removeSubtitlesModel(path: string): void;
  /** macOS's file picker, for a model that is somewhere else; nothing when it is cancelled. */
  chooseSubtitlesModel(prompt: string): string | undefined;
}

export type ToShell =
  | { type: 'reply'; id: number; value?: unknown; error?: string }
  /** The agent bridge started (with its address), stopped, or failed. */
  | { type: 'agent'; endpoint?: string; error?: string }
  /** How the relay, Tor and the proxies are doing: after each `connection`, and at every change. */
  | { type: 'connection'; status: import('../shared/connection').ConnectionStatus }
  /** A coding agent called a tool: the shell runs it and answers with a `toolResult`. */
  | { type: 'subtitles'; say: import('../shared/subtitles').SubtitlesSay }
  | { type: 'tool'; id: number; name: string; args: Record<string, unknown>; peer: import('../shared/agentTools').AgentPeer }
  | { type: 'fastDownload'; id: string; update: import('../shared/fastDownloads').FastDownloadUpdate }
  /** One part of a message too big to send at once; the parts, joined, are its JSON. */
  | { type: 'chunk'; id: number; index: number; total: number; data: string };

export type ToHost =
  | { type: 'call'; id: number; method: keyof HostMethods; params: unknown[] }
  /** Starts or stops the agent bridge; the token is checked on every request. */
  | { type: 'agent'; enabled: boolean; token: string }
  /** Which way pages go (connection.ts); the relay, Tor and wireproxy start and stop to match. */
  | { type: 'connection'; plan: import('../shared/connection').ConnectionPlan }
  | { type: 'toolResult'; id: number; result: import('../shared/agentTools').AgentResult }
  | { type: 'subtitles'; ask: import('../shared/subtitles').SubtitlesAsk };
