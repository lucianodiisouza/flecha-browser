/**
 * A private window that can't go direct: a Flecha of its own, incognito, on a profile thrown
 * away with it, and told its proxy on the command line.
 *
 * Why not an incognito window of the Flecha that is running: up to Chromium 159
 * incognito windows don't take a built-in extension's proxy, and Chromium's own requests (updates
 * of its parts, the time) go past it even in normal ones. The command line binds everything the program sends.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { WINDOW_HOST } from '../shared/connection';

const PREFIX = 'flecha-private-';

/**
 * Runs the window's Flecha ($2 and what follows) on its folder ($1), and clears the folder once
 * it is gone. It is told to quit, and made to 5 seconds later, when this process's end of the
 * pipe closes: also when this process is killed outright, which leaves it no time to do either.
 */
const KEEPER = `
dir=$1; shift; exec 3<&0
"$@" </dev/null 3<&- & flecha=$!
(read -r _ <&3; kill $flecha; sleep 5; kill -9 $flecha) & quitter=$!
wait $flecha
kill $quitter
for i in 1 2 3 4 5 6 7 8 9 10; do rm -rf "$dir" && break; sleep 0.3; done
`;

export interface PrivateWindow {
  /** The process it runs under. */
  pid: number | undefined;
  close(): void;
}

const ps = (field: string, pid: number) => {
  try {
    return execFileSync('/bin/ps', ['-ww', '-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};

/** The Flecha that runs this process, and the shell it was given if it isn't its own (a dev build). */
function runningFlecha(): { program: string; shellDir?: string } | undefined {
  if (process.env.FLECHA_APP) return { program: process.env.FLECHA_APP };
  for (let pid = process.ppid, i = 0; pid > 1 && i < 4; pid = Number(ps('ppid', pid)), i++) {
    const program = ps('comm', pid);
    if (!/\/Contents\/MacOS\/[^/]+$/.test(program)) continue;
    return { program, shellDir: /--flecha-shell-dir=(.+?)(?= --|$)/.exec(ps('args', pid))?.[1] };
  }
  return undefined;
}

/**
 * Whether the connection from a port of this computer to `to` was made by a process or one it
 * started. How a window's Flecha is told from any other program without giving it a password
 * where others can read it: every program can list the arguments of the rest.
 */
export async function madeBy(from: number, to: number, pid: number | undefined): Promise<boolean> {
  if (!pid) return false;
  const run = (program: string, args: string[]) => promisify(execFile)(program, args, { encoding: 'utf8', timeout: 10_000, maxBuffer: 1 << 24 });
  try {
    const [files, processes] = await Promise.all([run('/usr/sbin/lsof', ['-nP', '-a', `-iTCP@127.0.0.1:${from}`, '-sTCP:ESTABLISHED', '-Fpn']), run('/bin/ps', ['-axo', 'pid=,ppid='])]);
    const parents = new Map(processes.stdout.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number) as [number, number]));
    // "p123", then one "n127.0.0.1:from->127.0.0.1:to" for each end that process has.
    const makers = files.stdout.split(/^p/m).filter((one) => one.split('\n').includes(`n127.0.0.1:${from}->127.0.0.1:${to}`)).map((one) => parseInt(one, 10));
    const within = (one: number | undefined): boolean => !!one && (one === pid || within(parents.get(one)));
    return makers.length > 0 && makers.every(within);
  } catch {
    return false;
  }
}

/** What the window's Flecha is started with. */
export function windowArguments({ port, name, dir, shellDir }: { port: number; name: string; dir: string; shellDir?: string }) {
  return [
    `--user-data-dir=${dir}`,
    '--incognito',
    `--proxy-server=http://127.0.0.1:${port}`,
    // An extension's proxy would beat it. (One that a company's policy installs comes all the same: connection.ts watches.)
    '--disable-extensions',
    // The host isn't a site: how its shell knows what it is in (connection.ts).
    // `<-loopback>`: Chromium sends this computer's own addresses past every proxy unless told not
    // to, and a page could look there for what runs on it. The relay refuses them (connection.ts).
    `--proxy-bypass-list=${WINDOW_HOST},<-loopback>`,
    // Should anything try to look a name up itself, it finds nothing.
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
    '--disable-quic',
    '--no-pings',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--no-first-run',
    '--no-default-browser-check',
    // MacAppCodeSignClone: every start would leave a copy of the app on the disk. MediaRouter:
    // looks for televisions on your network. The rest asks Google for the time, and whether its
    // AI search is for you, with your language and country. Https…: most onion sites have only
    // http, which is as good there; for the rest the shell has HTTPS Only on.
    '--disable-features=MacAppCodeSignClone,MediaRouter,NetworkTimeServiceQuerying,AimEnabled,AimServerEligibilityEnabled,HttpsUpgrades,HttpsFirstModeIncognito,HttpsFirstBalancedMode,HttpsFirstBalancedModeAutoEnable',
    // Google's sign-in, asked at every start which accounts are signed in: none are here.
    `--gaia-url=http://${WINDOW_HOST}`,
    // Nothing of it is kept, so nothing has to be locked with a key from the keychain.
    '--use-mock-keychain',
    // The exact size of your screen is one more thing to recognize you by.
    '--window-size=1300,900',
    ...(shellDir ? [`--flecha-shell-dir=${shellDir}`] : []),
    // The program's own language, which dates and numbers in pages follow (Intl), whatever the
    // languages sites are told. macOS reads it like the one below; Chromium takes what follows for
    // an address, and written this way passes over it.
    '-AppleLanguages',
    '<array><string>en-US</string></array>',
    // Flecha's own update check knows nothing of Chromium's proxy. macOS takes "-Name value" for a
    // setting of this one run: here the address that follows, which as a yes or no reads as no.
    '-SUEnableAutomaticChecks',
    `http://${WINDOW_HOST}/#${name}`,
  ];
}

/** Chromium preferences the profile begins with: what has no switch. */
export const WINDOW_PREFERENCES = {
  // Only along the proxy; otherwise a page can learn this computer's address from it.
  webrtc: { ip_handling_policy: 'disable_non_proxied_udp' },
  // Your languages say where you may be from; most of the web speaks this one.
  intl: { selected_languages: 'en-US,en', accept_languages: 'en-US,en' },
  net: { network_prediction_options: 2 },
  search: { suggest_enabled: false },
  alternate_error_pages: { enabled: false },
  signin: { allowed: false, allowed_on_next_startup: false },
};

/** Profiles whose Flecha is gone, and whatever would have cleared them with it: this computer was switched off, say. */
export function clearLeftovers() {
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!name.startsWith(PREFIX)) continue;
    const dir = path.join(os.tmpdir(), name);
    try {
      // Chromium's lock is a link to "computer-pid".
      const pid = Number(fs.readlinkSync(path.join(dir, 'SingletonLock')).split('-').pop());
      if (ps('args', pid).includes(dir)) continue;
    } catch {
      // Not there yet: it may be starting.
      if (Date.now() - (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 60_000) continue;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.error('[flecha-host] private windows', err);
    }
  }
}

export function startWindow({ port, name }: { port: number; name: string }, closed: () => void): PrivateWindow {
  const flecha = process.platform === 'darwin' ? runningFlecha() : undefined;
  if (!flecha) throw new Error('This Flecha can’t open a window of its own for that. For now it works on macOS only.');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  fs.mkdirSync(path.join(dir, 'Default'));
  fs.writeFileSync(path.join(dir, 'Default', 'Preferences'), JSON.stringify(WINDOW_PREFERENCES));
  const child = spawn('/bin/sh', ['-c', KEEPER, 'sh', dir, flecha.program, ...windowArguments({ port, name, dir, shellDir: flecha.shellDir })], {
    stdio: ['pipe', 'ignore', 'ignore'],
    // A group of its own: what ends this process's leaves it be.
    detached: true,
    // Sites read the time zone; everyone's is the same here.
    env: { ...process.env, TZ: 'UTC' },
  });
  child.stdin.on('error', () => undefined);
  let over = false;
  const end = () => {
    if (!over) closed();
    over = true;
  };
  child.on('exit', end);
  child.on('error', end);
  return { pid: child.pid, close: () => void child.stdin.end() };
}
