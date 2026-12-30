/**
 * The programs phones need, found where their makers install them: Android's adb and emulator,
 * scrcpy's server, Xcode's simctl. Chromium starts the host without the shell's PATH, so they are
 * looked for by their usual places. Every one is run with a list of arguments, never by a shell.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SCRCPY } from '../shared/phones';
import { appSupport } from './browserImport';

const home = os.homedir();
const mac = process.platform === 'darwin';
const exe = process.platform === 'win32' ? '.exe' : '';

export interface RunOptions {
  timeout?: number;
  input?: string;
}

/** Runs a program and gives back what it wrote; when it fails, the error is its last line. */
export function run(file: string, args: string[], { timeout = 20_000, input }: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const said = `${stderr}\n${stdout}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      // simctl explains itself over several lines, the last one being the reason.
      reject(new Error(err.killed ? `${path.basename(file)} took too long` : (said.find((l) => /failure|INSTALL_/i.test(l)) ?? said.at(-1) ?? err.message)));
    });
    if (input !== undefined) {
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    }
  });
}

const firstFile = (files: Array<string | undefined>) => files.find((f) => f && fs.statSync(f, { throwIfNoEntry: false })?.isFile());

// ---- Android ---------------------------------------------------------------------

/** Where Android Studio puts the SDK, unless told otherwise. */
const sdks = () =>
  [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    mac ? path.join(home, 'Library/Android/sdk') : undefined,
    process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData/Local'), 'Android/Sdk') : undefined,
    path.join(home, 'Android/Sdk'),
    '/opt/homebrew/share/android-commandlinetools',
    '/usr/local/share/android-commandlinetools',
  ].filter((dir): dir is string => !!dir);

export const findAdb = () => firstFile([...sdks().map((dir) => path.join(dir, `platform-tools/adb${exe}`)), '/opt/homebrew/bin/adb', '/usr/local/bin/adb', '/usr/bin/adb']);
export const findEmulator = () => firstFile(sdks().map((dir) => path.join(dir, `emulator/emulator${exe}`)));

/** A virtual device's settings, as text; empty when it can't be read. */
export function readAvd(name: string): string {
  const folder = process.env.ANDROID_AVD_HOME ?? path.join(process.env.ANDROID_USER_HOME ?? path.join(home, '.android'), 'avd');
  try {
    const at = /^path=(.*)$/m.exec(fs.readFileSync(path.join(folder, `${name}.ini`), 'utf8'))?.[1].trim();
    return fs.readFileSync(path.join(at ?? path.join(folder, `${name}.avd`), 'config.ini'), 'utf8');
  } catch {
    return '';
  }
}

const ownScrcpy = () => path.join(appSupport('Flecha Browser'), 'Phones', `scrcpy-server-v${SCRCPY.version}`);
const isScrcpy = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex') === SCRCPY.sha256;

/** scrcpy's server: the one fetched from the Phones page, or the same version from Homebrew or a Linux package. */
export function findScrcpy(): Uint8Array | undefined {
  for (const file of [ownScrcpy(), '/opt/homebrew/share/scrcpy/scrcpy-server', '/usr/local/share/scrcpy/scrcpy-server', '/usr/share/scrcpy/scrcpy-server']) {
    // The size first, so another version isn't read for nothing.
    if (fs.statSync(file, { throwIfNoEntry: false })?.size !== SCRCPY.size) continue;
    const bytes = fs.readFileSync(file);
    if (isScrcpy(bytes)) return bytes;
  }
  return undefined;
}

/** Fetches scrcpy's server from its GitHub release, after a click on the Phones page that says so. */
export async function fetchScrcpy(url = SCRCPY.url): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!isScrcpy(bytes)) throw new Error('What GitHub sent isn’t the expected file, so it wasn’t kept');
  const file = ownScrcpy();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Whole or not at all, should Flecha quit in the middle.
  fs.writeFileSync(`${file}.part`, bytes);
  fs.renameSync(`${file}.part`, file);
}

// ---- iOS -------------------------------------------------------------------------

let simctlPath: string | undefined;

/**
 * Xcode's simctl. Not through /usr/bin/xcrun: on a Mac without developer tools that opens a
 * dialog offering to install them.
 */
export async function findSimctl(): Promise<string | undefined> {
  if (!mac) return undefined;
  if (simctlPath && firstFile([simctlPath])) return simctlPath;
  const developer = (await run('/usr/bin/xcode-select', ['-p']).catch(() => '')).trim();
  return (simctlPath = firstFile([developer && path.join(developer, 'usr/bin/simctl'), '/Applications/Xcode.app/Contents/Developer/usr/bin/simctl']));
}

/** A folder of its own for files on their way to a phone. */
export const tempFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-phone-'));
