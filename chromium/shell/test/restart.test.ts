/** Restarting Flecha from its native host: which app, which profile, and never by force. Run with `npm test`. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SCRIPT, holdsProfile, parseArgs, relaunch } from '../../native-host/restart.ts';

const FLECHA = '/Applications/Flecha.app/Contents/MacOS/Flecha';
const PROFILE = '/Users/me/Library/Application Support/Flecha Browser';
const unix = { skip: process.platform === 'win32' };

test('a process’s arguments are read whole, spaces included, without its environment', () => {
  const argc = Buffer.alloc(4);
  argc.writeUInt32LE(3);
  const strings = `${FLECHA}\0\0\0\0${FLECHA}\0--user-data-dir=/tmp/my profile\0about:blank\0HOME=/Users/me\0`;
  assert.deepEqual(parseArgs(Buffer.concat([argc, Buffer.from(strings), Buffer.alloc(64)])), {
    program: FLECHA,
    args: ['--user-data-dir=/tmp/my profile', 'about:blank'],
  });
});

test('the same app, profile and switches open again, not the pages it was given', () => {
  assert.deepEqual(relaunch(FLECHA, [], PROFILE), { app: '/Applications/Flecha.app', profile: PROFILE, switches: [] });
  const switches = ['--user-data-dir=/tmp/my profile', '--no-first-run'];
  assert.deepEqual(relaunch(FLECHA, [...switches, 'https://a.example/', '--', '--b'], PROFILE), { app: '/Applications/Flecha.app', profile: '/tmp/my profile', switches });
  // Not an app, or a folder that can't be found from here.
  assert.equal(relaunch('/usr/local/bin/node', [], PROFILE), undefined);
  assert.equal(relaunch(FLECHA, ['--user-data-dir=profile'], PROFILE), undefined);
});

test('a profile folder is a process’s only if its lock says so', unix, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-restart-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  assert.equal(holdsProfile(dir, 484), false);
  fs.symlinkSync('my-mac.local-17484', path.join(dir, 'SingletonLock'));
  assert.equal(holdsProfile(dir, 17484), true);
  assert.equal(holdsProfile(dir, 484), false);
});

/** Runs the script on a stand-in for Flecha, with stand-ins for what asks it to quit and opens it. */
async function run(t: import('node:test').TestContext, osascript: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-restart-'));
  const app = spawn('sleep', ['60']);
  t.after(() => {
    app.kill();
    fs.rmSync(dir, { recursive: true });
  });
  const stub = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('osascript', osascript);
  stub('open', `printf '%s\\n' "$@" > "${dir}/opened"`);
  stub('pgrep', 'exit 1');
  // No real waiting: giving up takes 120 turns.
  stub('sleep', ':');
  const args = ['-c', SCRIPT, 'flecha-restart', String(app.pid), '/Applications/Flecha.app', 'ask', '--user-data-dir=/tmp/my profile'];
  // Not spawnSync: the stand-in is this process's child, and stays listed until it is reaped here.
  const [status] = await once(spawn('/bin/sh', args, { stdio: 'ignore', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } }), 'exit');
  const opened = fs.existsSync(path.join(dir, 'opened')) ? fs.readFileSync(path.join(dir, 'opened'), 'utf8').trim().split('\n') : undefined;
  return { status, opened, alive: app.exitCode === null && app.signalCode === null };
}

test('it opens again once the process is gone, behind other apps if it was', unix, async (t) => {
  // The pid is the last argument.
  const quits = 'for pid; do :; done; kill "$pid"; echo';
  assert.deepEqual((await run(t, `${quits} behind`)).opened, ['-n', '-g', '-a', '/Applications/Flecha.app', '--args', '--user-data-dir=/tmp/my profile']);
  assert.deepEqual((await run(t, `${quits} front`)).opened, ['-n', '-a', '/Applications/Flecha.app', '--args', '--user-data-dir=/tmp/my profile']);
});

test('a Flecha that stays open is left alone, and nothing opens', unix, async (t) => {
  assert.deepEqual(await run(t, 'echo front'), { status: 2, opened: undefined, alive: true });
  assert.deepEqual(await run(t, 'exit 1'), { status: 3, opened: undefined, alive: true });
});
