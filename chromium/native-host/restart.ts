/**
 * Restarts Flecha, for the shell: an extension can't open chrome://restart. macOS only.
 *
 * Only ever the Flecha that started this host: its process is the host's parent, and the lock in
 * its profile folder has to name that same process, so another Flecha (another profile, a test
 * build) is out of reach. A small detached script then asks it to quit, the way the Dock does,
 * waits until it is gone and opens the same app again with the same profile and switches. It never
 * forces anything: when a page or a download holds the quit, it gives up and Flecha stays open.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const JXA = ['-l', 'JavaScript', '-e'];
/** Room for a process's arguments and environment. */
const ARGS_SIZE = 256 * 1024;

/** A process's arguments as macOS keeps them (sysctl KERN_PROCARGS2). `ps` would join them with spaces. */
const READ_ARGS = `function run([mib, size]) {
  ObjC.import('Foundation');
  ObjC.bindFunction('sysctl', ['int', ['void *', 'unsigned int', 'void *', 'void *', 'void *', 'unsigned long']]);
  const bytes = (b) => $.NSData.alloc.initWithBase64EncodedStringOptions(b, 0).mutableCopy;
  const name = bytes(mib), length = bytes(size), out = $.NSMutableData.dataWithLength(${ARGS_SIZE});
  if ($.sysctl(name.mutableBytes, 3, out.mutableBytes, length.mutableBytes, $(), 0)) throw new Error('sysctl');
  return out.base64EncodedStringWithOptions(0).js;
}`;

/** Asks one process to quit, as its own Quit command does. Says whether it was the app in front. */
const ASK_TO_QUIT = `function run([pid]) {
  ObjC.import('AppKit');
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(+pid);
  const front = app.active;
  if (!app.terminate) throw new Error('not asked');
  return front ? 'front' : 'behind';
}`;

/** The script's exit codes; 0 is Flecha opened again. */
const HELD = 2;
const TRIES = 120;

/**
 * $1 the process, $2 the app, $3 ASK_TO_QUIT, then the switches. An update waiting for Flecha to
 * quit replaces the app before it opens again, so that no running Flecha has its files swapped.
 * (The brackets keep pgrep from finding this script's own text.)
 */
export const SCRIPT = `
pid=$1 app=$2 ask=$3; shift 3
started=$(ps -o lstart= -p "$pid")
[ -n "$started" ] || exit 3
front=$(osascript ${JXA.join(' ')} "$ask" "$pid") || exit 3
n=0
while [ "$(ps -o lstart= -p "$pid")" = "$started" ]; do
  n=$((n + 1)); [ $n -gt ${TRIES} ] && exit ${HELD}
  sleep 0.5
done
n=0
while pgrep -f "/Autoupdat[e].*dev[.]oprimo[.]flecha[.]browser" >/dev/null && [ $n -lt ${TRIES} ]; do n=$((n + 1)); sleep 0.5; done
behind=; [ "$front" = front ] || behind=-g
for wait in 1 2 4; do
  open -n $behind -a "$app" --args "$@" && exit 0
  sleep $wait
done
exit 3
`;

/** The program and arguments in a KERN_PROCARGS2 buffer: argc, the program's path, padding, then argc strings. */
export function parseArgs(buffer: Buffer): { program: string; args: string[] } {
  const argc = buffer.readUInt32LE(0);
  let at = buffer.indexOf(0, 4);
  const program = buffer.toString('utf8', 4, at);
  while (buffer[at] === 0) at++;
  const args: string[] = [];
  while (args.length < argc && at < buffer.length) {
    const end = buffer.indexOf(0, at);
    if (end < 0) break;
    args.push(buffer.toString('utf8', at, end));
    at = end + 1;
  }
  return { program, args: args.slice(1) };
}

/** What to open again: the app, its profile folder, and its switches without the pages it was given. */
export function relaunch(program: string, args: string[], defaultProfile: string): { app: string; profile: string; switches: string[] } | undefined {
  const app = /^(\/.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(program)?.[1];
  const end = args.indexOf('--');
  const switches = (end < 0 ? args : args.slice(0, end)).filter((a) => a.startsWith('--'));
  const given = switches.filter((a) => a.startsWith('--user-data-dir=')).at(-1);
  const profile = given ? given.slice('--user-data-dir='.length) : defaultProfile;
  return app && path.isAbsolute(profile) ? { app, profile, switches } : undefined;
}

/** Whether Chromium's lock on a profile folder ("<computer>-<process>") is this process's. */
export function holdsProfile(profile: string, pid: number): boolean {
  try {
    return fs.readlinkSync(path.join(profile, 'SingletonLock')).endsWith(`-${pid}`);
  } catch {
    return false;
  }
}

/** Resolves only if Flecha is still open: 'held' when something kept it from quitting. Rejects when it can't be asked. */
export async function restartFlecha(defaultProfile: string): Promise<'held'> {
  if (process.platform !== 'darwin') throw new Error('Flecha restarts itself only on macOS');
  const pid = process.ppid;
  const mib = Buffer.alloc(12);
  // CTL_KERN, KERN_PROCARGS2
  [1, 49, pid].forEach((n, i) => mib.writeInt32LE(n, i * 4));
  const size = Buffer.alloc(8);
  size.writeUInt32LE(ARGS_SIZE);
  const { stdout } = await promisify(execFile)('osascript', [...JXA, READ_ARGS, mib.toString('base64'), size.toString('base64')], { maxBuffer: 2 * ARGS_SIZE });
  const { program, args } = parseArgs(Buffer.from(stdout, 'base64'));
  const again = relaunch(program, args, defaultProfile);
  if (!again || pid !== process.ppid || !holdsProfile(again.profile, pid)) throw new Error('This host wasn’t started by a Flecha it can restart');
  // Detached, with nothing of the host's: this host ends with the browser, the script doesn't.
  const script = spawn('/bin/sh', ['-c', SCRIPT, 'flecha-restart', String(pid), again.app, ASK_TO_QUIT, ...again.switches], { detached: true, stdio: 'ignore', cwd: '/' });
  return new Promise((resolve, reject) => {
    script.on('error', reject);
    script.on('exit', (code) => (code === HELD ? resolve('held') : reject(new Error('Flecha couldn’t be asked to quit'))));
  });
}
