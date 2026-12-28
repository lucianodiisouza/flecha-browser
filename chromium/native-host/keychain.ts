/**
 * Secrets the user types into Flecha (an API key, a proxy's password), in the macOS login
 * keychain rather than in Flecha's own state, which is exported and backed up as plain JSON.
 *
 * It goes through /usr/bin/security, so like any item made that way, other programs running as
 * this user can ask for it too: it keeps secrets out of files, not away from malware.
 */
import { execFile, spawn } from 'node:child_process';

const TOOL = '/usr/bin/security';
const ACCOUNT = 'Flecha';
const service = (name: string) => {
  // The name is part of a command line read by `security -i`.
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,80}$/.test(name)) throw new Error('Not a name for a secret');
  return `Flecha ${name}`;
};

export const canKeepSecrets = process.platform === 'darwin';

function mac() {
  if (!canKeepSecrets) throw new Error('Flecha can only keep secrets on macOS for now');
}

/** Saves a secret, replacing the one of the same name. */
export async function saveSecret(name: string, value: string): Promise<void> {
  mac();
  if (!value) throw new Error('There is nothing to save');
  // Commands come from stdin: arguments would show the secret to every program that lists processes.
  // Base64 needs no quoting there, and comes back as it went in whatever the characters.
  const command = `add-generic-password -U -a "${ACCOUNT}" -s "${service(name)}" -w ${Buffer.from(value).toString('base64')}\n`;
  await new Promise<void>((resolve, reject) => {
    const tool = spawn(TOOL, ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] });
    tool.on('error', reject);
    tool.on('close', () => resolve());
    tool.stdin.end(command);
  });
  // `security -i` ends well even when a command in it failed.
  if ((await readSecret(name)) !== value) throw new Error('The keychain didn’t save it');
}

/** The secret, or undefined when there is none (or macOS wasn't allowed to hand it over). */
export function readSecret(name: string): Promise<string | undefined> {
  mac();
  return new Promise((resolve) => {
    execFile(TOOL, ['find-generic-password', '-a', ACCOUNT, '-s', service(name), '-w'], (err, stdout) =>
      resolve(err ? undefined : Buffer.from(stdout.trim(), 'base64').toString('utf8') || undefined),
    );
  });
}

/** Whether there is a secret of that name, without reading it. */
export function hasSecret(name: string): Promise<boolean> {
  if (!canKeepSecrets) return Promise.resolve(false);
  return new Promise((resolve) => execFile(TOOL, ['find-generic-password', '-a', ACCOUNT, '-s', service(name)], (err) => resolve(!err)));
}

export function deleteSecret(name: string): Promise<void> {
  mac();
  return new Promise((resolve) => execFile(TOOL, ['delete-generic-password', '-a', ACCOUNT, '-s', service(name)], () => resolve()));
}
