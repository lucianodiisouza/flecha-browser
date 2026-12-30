/**
 * Whether macOS has a proxy set, and each time that changes. A proxy setting of Flecha's takes
 * the place of macOS's, so the shell (connection.ts) keeps one for onion sites only while there
 * is none. Other systems aren't asked.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';

/** What macOS posts when its proxy settings change. */
const CHANGED = 'com.apple.system.config.proxy_change';
/** A change that comes between two waits is seen this much later. */
const LOOK_EVERY = 30_000;

/** From `scutil --proxy`. One that only a VPN's own network has counts too. */
export const hasProxy = (said: string) => /^\s*(HTTPEnable|HTTPSEnable|SOCKSEnable|ProxyAutoConfigEnable|ProxyAutoDiscoveryEnable) : 1$/m.test(said);

const read = () => new Promise<boolean | undefined>((resolve) => execFile('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 10_000 }, (err, out) => resolve(err ? undefined : hasProxy(out))));

/** Says it before it resolves, unless it can't be told, and at every look from then on. Resolves with what ends it. */
export async function watchMacProxy(says: (set: boolean) => void, changed = CHANGED): Promise<() => void> {
  if (process.platform !== 'darwin') return () => {};
  let stopped = false;
  let waiter: ChildProcess | undefined;
  const look = async () => {
    const set = await read();
    if (!stopped && set !== undefined) says(set);
  };
  const wait = () => {
    // Ends at the first one posted.
    waiter = spawn('/usr/bin/notifyutil', ['-1', changed], { stdio: 'ignore' });
    waiter.on('error', () => undefined);
    waiter.on('exit', (code) => {
      if (stopped || code !== 0) return;
      wait();
      void look();
    });
  };
  wait();
  const timer = setInterval(() => void look(), LOOK_EVERY);
  await look();
  return () => {
    stopped = true;
    clearInterval(timer);
    waiter?.kill();
  };
}
